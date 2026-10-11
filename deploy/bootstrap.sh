#!/usr/bin/env bash
# One-time (and safe to re-run) setup of the Google Cloud project for the hosted app:
# APIs, image registry, service accounts, Cloud SQL (Postgres 16 + pgvector), Secret Manager,
# Firebase (web app and sign-in providers). Billable resources: Cloud SQL (db-f1-micro, roughly
# USD 10/month), Cloud Run (scales to zero), Cloud Scheduler (a few cents), SMS for phone sign-in.
#
#   SUPERUSER_IDENTIFIER=you@example.com ./deploy/bootstrap.sh
#
# Needs: gcloud auth login (personal account). Reads ANTHROPIC_* and GOOGLE_CLIENT_* from the repo's
# .env once to seed Secret Manager; generates fresh keys for the cloud (never the local ones).
set -euo pipefail
cd "$(dirname "$0")/.."
source deploy/config.sh
say() { printf '\n== %s\n' "$*"; }
envval() { grep -E "^$1=" .env 2>/dev/null | head -1 | cut -d= -f2- | sed -e 's/^"//' -e 's/"$//'; }

say "Project $PROJECT"
if [ -z "$PROJECT_NUMBER" ]; then
  gcloud projects create "$PROJECT" --name "$SERVICE"
  PROJECT_NUMBER=$(gcloud projects describe "$PROJECT" --format='value(projectNumber)')
  RUN_URL=https://$SERVICE-$PROJECT_NUMBER.$REGION.run.app
fi
if [ "$(gcloud billing projects describe "$PROJECT" --format='value(billingEnabled)')" != "True" ]; then
  [ -n "$BILLING_ACCOUNT" ] || { echo "Billing is off for $PROJECT. Re-run with BILLING_ACCOUNT=<id> (gcloud billing accounts list)"; exit 1; }
  gcloud billing projects link "$PROJECT" --billing-account "$BILLING_ACCOUNT"
fi

say "APIs"
gcloud services enable run.googleapis.com sqladmin.googleapis.com secretmanager.googleapis.com \
  artifactregistry.googleapis.com cloudbuild.googleapis.com cloudscheduler.googleapis.com \
  identitytoolkit.googleapis.com firebase.googleapis.com iam.googleapis.com --project "$PROJECT"

# A freshly enabled API can take a minute or two to accept calls; retry until it does
retry() { local n=0; until "$@"; do n=$((n+1)); [ $n -ge 12 ] && return 1; echo "  (waiting for Google to finish enabling APIs, retry $n)"; sleep 15; done; }

say "Image registry"
gcloud artifacts repositories describe "$REPO" --location "$REGION" --project "$PROJECT" >/dev/null 2>&1 ||
  retry gcloud artifacts repositories create "$REPO" --repository-format docker --location "$REGION" --project "$PROJECT" --quiet

say "Service accounts"
for sa in "$RUN_SA" "$SCHED_SA"; do
  gcloud iam service-accounts describe "$sa@$PROJECT.iam.gserviceaccount.com" --project "$PROJECT" >/dev/null 2>&1 ||
    retry gcloud iam service-accounts create "$sa" --project "$PROJECT" --display-name "$sa"
done
for role in roles/cloudsql.client roles/firebaseauth.viewer roles/logging.logWriter; do
  gcloud projects add-iam-policy-binding "$PROJECT" --member "serviceAccount:$RUN_SA_EMAIL" --role "$role" --condition None --quiet >/dev/null
done

say "Cloud SQL ($SQL_INSTANCE, $SQL_TIER)"
if ! gcloud sql instances describe "$SQL_INSTANCE" --project "$PROJECT" >/dev/null 2>&1; then
  retry gcloud sql instances create "$SQL_INSTANCE" --project "$PROJECT" --region "$REGION" \
    --database-version POSTGRES_16 --edition enterprise --tier "$SQL_TIER" --storage-size 10 --storage-auto-increase \
    --availability-type zonal --backup-start-time 08:00 --enable-point-in-time-recovery
fi
gcloud sql databases describe "$DB_NAME" --instance "$SQL_INSTANCE" --project "$PROJECT" >/dev/null 2>&1 ||
  gcloud sql databases create "$DB_NAME" --instance "$SQL_INSTANCE" --project "$PROJECT"

secret_exists() { gcloud secrets describe "$SERVICE-$1" --project "$PROJECT" >/dev/null 2>&1; }
# Value on stdin, so it never appears in the process list
put_secret() {
  if secret_exists "$1"; then gcloud secrets versions add "$SERVICE-$1" --data-file=- --project "$PROJECT" >/dev/null
  else gcloud secrets create "$SERVICE-$1" --data-file=- --replication-policy automatic --project "$PROJECT" >/dev/null; fi
}

say "Database user"
if ! secret_exists database-url; then
  pw=$(openssl rand -hex 24)
  gcloud sql users create "$DB_USER" --instance "$SQL_INSTANCE" --project "$PROJECT" --password "$pw" >/dev/null 2>&1 ||
    gcloud sql users set-password "$DB_USER" --instance "$SQL_INSTANCE" --project "$PROJECT" --password "$pw" >/dev/null
  printf 'postgresql://%s:%s@localhost/%s?host=/cloudsql/%s' "$DB_USER" "$pw" "$DB_NAME" "$SQL_CONN" | put_secret database-url
  unset pw
fi

say "Secrets"
secret_exists credential-master-key || openssl rand -base64 32 | tr -d '\n' | put_secret credential-master-key
# The keyed hash behind every user id. Never rotate it: ids are fixed at registration.
secret_exists user-id-pepper || openssl rand -base64 48 | tr -d '\n' | put_secret user-id-pepper
# Optional: only from variables you pass on this command line, never read from .env, so a work
# account's key is not copied into a personal project by accident
for name in "${OPTIONAL_SECRETS[@]}"; do
  var=$(secret_env "$name")
  if [ -n "${!var:-}" ]; then printf '%s' "${!var}" | put_secret "$name"; echo "  set $name"
  elif ! secret_exists "$name"; then echo "  $name not set (pass $var=... to set it)"; fi
done
if ! secret_exists superuser-identifier; then
  [ -n "${SUPERUSER_IDENTIFIER:-}" ] || { echo "Run with SUPERUSER_IDENTIFIER=<your email or +1… phone> the first time"; exit 1; }
  printf '%s' "$SUPERUSER_IDENTIFIER" | put_secret superuser-identifier
fi
for s in "${REQUIRED_SECRETS[@]}" "${OPTIONAL_SECRETS[@]}"; do
  secret_exists "$s" || continue
  gcloud secrets add-iam-policy-binding "$SERVICE-$s" --project "$PROJECT" --member "serviceAccount:$RUN_SA_EMAIL" --role roles/secretmanager.secretAccessor --quiet >/dev/null
done

say "Firebase"
# Firebase Management API with the gcloud sign-in (no Firebase CLI login needed)
TOKEN=$(gcloud auth print-access-token)
fb() { curl -sf -H "Authorization: Bearer $TOKEN" -H "x-goog-user-project: $PROJECT" -H "Content-Type: application/json" "$@"; }
FB=https://firebase.googleapis.com/v1beta1/projects/$PROJECT
wait_op() { for _ in $(seq 1 30); do fb "https://firebase.googleapis.com/v1beta1/$1" | grep -q '"done": *true' && return 0; sleep 4; done; echo "Timed out waiting for $1"; return 1; }
if ! fb "$FB" >/dev/null; then
  op=$(fb -X POST "$FB:addFirebase" -d '{}' | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8')).name")
  wait_op "$op"
fi
APP_ID=$(fb "$FB/webApps" | node -pe "const a=(JSON.parse(require('fs').readFileSync(0,'utf8')).apps||[]);(a.find(x=>x.displayName==='web')||a[0]||{}).appId||''")
if [ -z "$APP_ID" ]; then
  op=$(fb -X POST "$FB/webApps" -d '{"displayName":"web"}' | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8')).name")
  wait_op "$op"
  APP_ID=$(fb "$FB/webApps" | node -pe "(JSON.parse(require('fs').readFileSync(0,'utf8')).apps||[])[0].appId")
fi
fb "$FB/webApps/$APP_ID/config" | node -e "
let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const c=JSON.parse(s);
console.log('FIREBASE_API_KEY='+c.apiKey);console.log('FIREBASE_AUTH_DOMAIN='+c.authDomain);console.log('FIREBASE_APP_ID='+c.appId)})" > deploy/.env.deploy
echo "GOOGLE_CLIENT_ID=${GOOGLE_CLIENT_ID:-}" >> deploy/.env.deploy
echo "wrote deploy/.env.deploy (public web config; gitignored)"

say "Sign-in providers (email + password, phone) and authorized domains"
body=$(cat <<JSON
{"signIn":{"email":{"enabled":true,"passwordRequired":true},"phoneNumber":{"enabled":true}},
 "authorizedDomains":["localhost","$PROJECT.firebaseapp.com","$PROJECT.web.app","${RUN_URL#https://}"]}
JSON
)
# A new project has no Authentication yet (the console's "Get started"); this does the same.
# It is Identity Platform: free for email sign-in at tester scale, SMS billed per message.
curl -s -X POST -H "Authorization: Bearer $TOKEN" -H "x-goog-user-project: $PROJECT" -H "Content-Type: application/json" \
  "https://identitytoolkit.googleapis.com/v2/projects/$PROJECT/identityPlatform:initializeAuth" -d '{}' >/dev/null || true
if ! curl -sf -X PATCH -H "Authorization: Bearer $TOKEN" -H "x-goog-user-project: $PROJECT" -H "Content-Type: application/json" \
  "https://identitytoolkit.googleapis.com/admin/v2/projects/$PROJECT/config?updateMask=signIn.email,signIn.phoneNumber,authorizedDomains" -d "$body" >/dev/null; then
  echo "Could not configure sign-in automatically. In the Firebase console: Authentication > Get started, enable"
  echo "Email/Password and Phone, and add ${RUN_URL#https://} under Settings > Authorized domains. Then re-run."
fi

cat <<NEXT

Bootstrap done. Two things only you can do in the Google Cloud console:
  1. APIs & Services > Credentials > your OAuth client: add the redirect URI
       $RUN_URL/api/setup/google/callback
  2. OAuth consent screen > Test users: add each tester's Google account (Gmail scopes are restricted;
     while the app is in Testing, Google expires their connection after 7 days and they reconnect).
Phone sign-in needs the Blaze (pay-as-you-go) plan; SMS is billed per message.
Next: ./deploy/deploy.sh
NEXT

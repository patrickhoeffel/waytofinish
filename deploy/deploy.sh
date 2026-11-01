#!/usr/bin/env bash
# Builds the image in Cloud Build, migrates the database, deploys the service and the sync job,
# and schedules the job every ten minutes. Re-run for every release.
set -euo pipefail
cd "$(dirname "$0")/.."
source deploy/config.sh
[ -f deploy/.env.deploy ] || { echo "Run deploy/bootstrap.sh first"; exit 1; }
set -a; source deploy/.env.deploy; set +a
say() { printf '\n== %s\n' "$*"; }

SHA=$(git rev-parse --short HEAD)
# Releases come from GitHub Actions; a local deploy is the break-glass path and must be committed
if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
  [ "${ALLOW_DIRTY:-}" = 1 ] || { echo "Uncommitted changes: commit them, or set ALLOW_DIRTY=1 for an emergency deploy"; exit 1; }
  SHA="$SHA-dirty"
fi
VERSION=$(node -p "require('./package.json').version")
IMAGE="$REGION-docker.pkg.dev/$PROJECT/$REPO/app:$SHA"

say "Build $IMAGE"
# Submitted without log streaming: streaming needs project-wide Viewer, and the deployer is narrower
BUILD_ID=$(gcloud builds submit --project "$PROJECT" --config deploy/cloudbuild.yaml --async --format='value(id)' \
  --substitutions "_IMAGE=$IMAGE,_FIREBASE_API_KEY=$FIREBASE_API_KEY,_FIREBASE_AUTH_DOMAIN=$FIREBASE_AUTH_DOMAIN,_FIREBASE_APP_ID=$FIREBASE_APP_ID,_APP_VERSION=$VERSION,_BUILD_SHA=$SHA" .)
echo "Build $BUILD_ID: https://console.cloud.google.com/cloud-build/builds/$BUILD_ID?project=$PROJECT_NUMBER"
while :; do
  status=$(gcloud builds describe "$BUILD_ID" --project "$PROJECT" --format='value(status)')
  case $status in
    SUCCESS) echo "Build succeeded"; break ;;
    FAILURE|INTERNAL_ERROR|TIMEOUT|CANCELLED|EXPIRED) echo "Build $status. Logs: the link above"; exit 1 ;;
    *) sleep 15 ;;
  esac
done

# Every secret that exists is mounted; optional ones (Anthropic, Google OAuth) may be missing
SECRET_FLAGS=""
for name in "${REQUIRED_SECRETS[@]}" "${OPTIONAL_SECRETS[@]}"; do
  gcloud secrets describe "$SERVICE-$name" --project "$PROJECT" >/dev/null 2>&1 || continue
  SECRET_FLAGS="${SECRET_FLAGS:+$SECRET_FLAGS,}$(secret_env "$name")=$SERVICE-$name:latest"
done
# "^@^" makes "@" the separator, so CORS_ORIGINS can hold a comma-separated list
ENV_FLAGS="^@^WEFTOTUM_MODE=cloud@NODE_ENV=production@FIREBASE_PROJECT_ID=$PROJECT@GOOGLE_CLIENT_ID=${GOOGLE_CLIENT_ID:-}@REGISTRATION=$REGISTRATION@API_PUBLIC_URL=$PUBLIC_URL@WEB_URL=$PUBLIC_URL@CORS_ORIGINS=$PUBLIC_URL,$RUN_URL@AI_DAILY_LIMIT_USD=${AI_DAILY_LIMIT_USD:-1.00}@AUTO_SYNC_DEFAULT=${AUTO_SYNC_DEFAULT:-off}"
COMMON=(--image "$IMAGE" --region "$REGION" --project "$PROJECT" --service-account "$RUN_SA_EMAIL"
  --set-cloudsql-instances "$SQL_CONN" --set-secrets "$SECRET_FLAGS" --set-env-vars "$ENV_FLAGS")

say "Migrate"
gcloud run jobs deploy "$SERVICE-migrate" "${COMMON[@]}" --command node --args migrate.mjs --max-retries 0 --task-timeout 600 --quiet
gcloud run jobs execute "$SERVICE-migrate" --region "$REGION" --project "$PROJECT" --wait

say "Service"
gcloud run deploy "$SERVICE" "${COMMON[@]}" --allow-unauthenticated --port 8080 \
  --min-instances 0 --max-instances 3 --concurrency 80 --timeout 600 --memory 1Gi --cpu 1 --quiet

say "Sync job"
gcloud run jobs deploy "$SERVICE-sync" "${COMMON[@]}" --command node --args sync-all.mjs --max-retries 0 --task-timeout 900 --memory 1Gi --quiet
gcloud run jobs add-iam-policy-binding "$SERVICE-sync" --region "$REGION" --project "$PROJECT" \
  --member "serviceAccount:$SCHED_SA_EMAIL" --role roles/run.invoker --quiet >/dev/null
JOB_URI="https://run.googleapis.com/v2/projects/$PROJECT/locations/$REGION/jobs/$SERVICE-sync:run"
if gcloud scheduler jobs describe "$SERVICE-sync" --location "$REGION" --project "$PROJECT" >/dev/null 2>&1; then
  gcloud scheduler jobs update http "$SERVICE-sync" --location "$REGION" --project "$PROJECT" --schedule "$SYNC_SCHEDULE" \
    --uri "$JOB_URI" --http-method POST --oauth-service-account-email "$SCHED_SA_EMAIL" --quiet >/dev/null
else
  gcloud scheduler jobs create http "$SERVICE-sync" --location "$REGION" --project "$PROJECT" --schedule "$SYNC_SCHEDULE" \
    --uri "$JOB_URI" --http-method POST --oauth-service-account-email "$SCHED_SA_EMAIL" --quiet >/dev/null
fi

say "Smoke test"
curl -sf "$RUN_URL/health" && echo
code=$(curl -s -o /dev/null -w '%{http_code}' "$RUN_URL/api/me")
[ "$code" = 401 ] && echo "API refuses unauthenticated requests (401): good" || { echo "Expected 401 from /api/me, got $code"; exit 1; }
echo "Deployed $SHA to $PUBLIC_URL (also $RUN_URL)"

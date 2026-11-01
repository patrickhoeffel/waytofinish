#!/usr/bin/env bash
# Stores the optional keys in Secret Manager for the hosted app, asking for each one with hidden
# input (nothing lands in shell history or on screen), then redeploys so the service picks them up.
# Press Enter to skip a key and keep what is already stored.
#
#   PROJECT=waytofinish ./deploy/set-keys.sh
set -euo pipefail
cd "$(dirname "$0")/.."
source deploy/config.sh
echo "Project: $PROJECT  (gcloud configuration: $CLOUDSDK_ACTIVE_CONFIG_NAME, account: $(gcloud config get-value account 2>/dev/null))"
[ -n "$PROJECT_NUMBER" ] || { echo "Cannot see project $PROJECT with this account."; exit 1; }

secret_exists() { gcloud secrets describe "$SERVICE-$1" --project "$PROJECT" >/dev/null 2>&1; }
put_secret() {
  if secret_exists "$1"; then gcloud secrets versions add "$SERVICE-$1" --data-file=- --project "$PROJECT" >/dev/null
  else gcloud secrets create "$SERVICE-$1" --data-file=- --replication-policy automatic --project "$PROJECT" >/dev/null; fi
  gcloud secrets add-iam-policy-binding "$SERVICE-$1" --project "$PROJECT" --member "serviceAccount:$RUN_SA_EMAIL" --role roles/secretmanager.secretAccessor --quiet >/dev/null
}
ask() { # $1 prompt, $2 hidden(1/0) -> prints the value
  local v
  if [ "$2" = 1 ]; then read -r -s -p "$1: " v; echo >&2; else read -r -p "$1: " v; fi
  printf '%s' "$v" | tr -d '[:space:]'
}

changed=0
v=$(ask "Anthropic API key (sk-ant-…), Enter to skip" 1)
if [ -n "$v" ]; then
  case $v in sk-ant-*) ;; *) echo "That doesn't look like an Anthropic key (should start sk-ant-). Skipped."; v="";; esac
  [ -n "$v" ] && { printf '%s' "$v" | put_secret anthropic-api-key; echo "  saved anthropic-api-key"; changed=1; }
fi
v=$(ask "Anthropic workspace ID (wrkspc_…), Enter to skip" 0)
[ -n "$v" ] && { printf '%s' "$v" | put_secret anthropic-workspace-id; echo "  saved anthropic-workspace-id"; changed=1; }

# Other providers' keys: for agents whose model (MODEL_<ROLE>) is theirs, and the comparison job.
# Users can also bring their own key in Settings › AI; these are the app's.
ask_key() { # $1 secret name, $2 label, $3 prefix pattern, $4 example prefix
  local v; v=$(ask "$2 API key ($4…), Enter to skip" 1)
  [ -n "$v" ] || return 0
  case $v in $3) printf '%s' "$v" | put_secret "$1"; echo "  saved $1"; changed=1;; *) echo "That doesn't look like a $2 key (should start $4). Skipped.";; esac
}
ask_key openai-api-key OpenAI 'sk-*' sk-
ask_key gemini-api-key 'Google Gemini' 'AIza*' AIza
ask_key xai-api-key xAI 'xai-*' xai-

cid=$(ask "Google OAuth client ID (…apps.googleusercontent.com), Enter to skip" 0)
if [ -n "$cid" ]; then
  case $cid in *.apps.googleusercontent.com) ;; *) echo "That doesn't look like a client ID. Skipped."; cid="";; esac
fi
if [ -n "$cid" ]; then
  csec=$(ask "Google OAuth client secret (GOCSPX-…)" 1)
  [ -n "$csec" ] || { echo "A client ID needs its secret. Skipped Google."; cid=""; }
fi
if [ -n "$cid" ]; then
  printf '%s' "$csec" | put_secret google-client-secret; echo "  saved google-client-secret"
  # The client ID is public: it lives in deploy/.env.deploy (gitignored) and the service environment
  if grep -q '^GOOGLE_CLIENT_ID=' deploy/.env.deploy; then sed -i '' "s#^GOOGLE_CLIENT_ID=.*#GOOGLE_CLIENT_ID=$cid#" deploy/.env.deploy
  else echo "GOOGLE_CLIENT_ID=$cid" >> deploy/.env.deploy; fi
  echo "  saved GOOGLE_CLIENT_ID in deploy/.env.deploy"; changed=1
fi

echo
echo "Stored keys now:"; for s in "${OPTIONAL_SECRETS[@]}"; do secret_exists "$s" && echo "  ✓ $s" || echo "  · $s (not set)"; done
[ $changed = 1 ] || { echo "Nothing changed; not redeploying."; exit 0; }
echo; echo "Redeploying so the service picks them up (about 5 minutes)…"
PUBLIC_URL=${PUBLIC_URL:-https://waytofinish.com} ./deploy/deploy.sh

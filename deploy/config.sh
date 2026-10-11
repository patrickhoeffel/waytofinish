# Shared settings for bootstrap.sh and deploy.sh. Override any of these in the environment.

# Which gcloud configuration and Firebase account to use. The project lives under a personal
# account, kept apart from any work configuration (gcloud config configurations list).
export CLOUDSDK_ACTIVE_CONFIG_NAME=${GCLOUD_CONFIG:-personal}
FIREBASE_ACCOUNT=${FIREBASE_ACCOUNT:-$(gcloud config get-value account 2>/dev/null)}
firebase() { command firebase --account "$FIREBASE_ACCOUNT" "$@"; }
PROJECT=${PROJECT:?Set PROJECT to the Google Cloud project id}
REGION=${REGION:-us-central1}
SERVICE=${SERVICE:-weftotum}
SQL_INSTANCE=${SQL_INSTANCE:-weftotum-db}
SQL_TIER=${SQL_TIER:-db-f1-micro}
DB_NAME=${DB_NAME:-weftotum}
DB_USER=${DB_USER:-weftotum}
REPO=${REPO:-weftotum}
RUN_SA=${RUN_SA:-weftotum-run}
SCHED_SA=${SCHED_SA:-weftotum-scheduler}
SYNC_SCHEDULE=${SYNC_SCHEDULE:-*/10 * * * *}
REGISTRATION=${REGISTRATION:-invite}
# Secrets in Secret Manager (values never pass through the command line or logs)
SECRETS=(database-url credential-master-key user-id-pepper anthropic-api-key anthropic-workspace-id google-client-secret superuser-identifier)

BILLING_ACCOUNT=${BILLING_ACCOUNT:-}
PROJECT_NUMBER=$(gcloud projects describe "$PROJECT" --format='value(projectNumber)' 2>/dev/null || true)
RUN_URL=${RUN_URL:-https://$SERVICE-$PROJECT_NUMBER.$REGION.run.app}
SQL_CONN="$PROJECT:$REGION:$SQL_INSTANCE"
RUN_SA_EMAIL="$RUN_SA@$PROJECT.iam.gserviceaccount.com"
SCHED_SA_EMAIL="$SCHED_SA@$PROJECT.iam.gserviceaccount.com"

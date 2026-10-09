# Shared settings for bootstrap.sh and deploy.sh. Override any of these in the environment.
PROJECT=${PROJECT:-weftotum-dev}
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

PROJECT_NUMBER=$(gcloud projects describe "$PROJECT" --format='value(projectNumber)')
RUN_URL=${RUN_URL:-https://$SERVICE-$PROJECT_NUMBER.$REGION.run.app}
SQL_CONN="$PROJECT:$REGION:$SQL_INSTANCE"
RUN_SA_EMAIL="$RUN_SA@$PROJECT.iam.gserviceaccount.com"
SCHED_SA_EMAIL="$SCHED_SA@$PROJECT.iam.gserviceaccount.com"

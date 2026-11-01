# Shared settings for bootstrap.sh and deploy.sh. Override any of these in the environment.

# Which gcloud configuration and Firebase account to use. The project lives under a personal
# account, kept apart from any work configuration (gcloud config configurations list).
export CLOUDSDK_ACTIVE_CONFIG_NAME=${GCLOUD_CONFIG:-personal}
PROJECT=${PROJECT:?Set PROJECT to the Google Cloud project id}
REGION=${REGION:-us-central1}
SERVICE=${SERVICE:-waytofinish}
SQL_INSTANCE=${SQL_INSTANCE:-$SERVICE-db}
SQL_TIER=${SQL_TIER:-db-f1-micro}
DB_NAME=${DB_NAME:-waytofinish}
DB_USER=${DB_USER:-app}
REPO=${REPO:-$SERVICE}
RUN_SA=${RUN_SA:-$SERVICE-run}
SCHED_SA=${SCHED_SA:-$SERVICE-scheduler}
SYNC_SCHEDULE=${SYNC_SCHEDULE:-*/10 * * * *}
REGISTRATION=${REGISTRATION:-invite}
# Secrets in Secret Manager, named "$SERVICE-<name>" (values never pass through the command line or logs).
# Required ones are generated or asked for; optional ones are only set when you provide them.
REQUIRED_SECRETS=(database-url credential-master-key user-id-pepper superuser-identifier)
OPTIONAL_SECRETS=(anthropic-api-key anthropic-workspace-id openai-api-key gemini-api-key xai-api-key google-client-secret)
# Secret name -> environment variable in the service
secret_env() { case $1 in database-url) echo DATABASE_URL;; credential-master-key) echo CREDENTIAL_MASTER_KEY;; user-id-pepper) echo USER_ID_PEPPER;; superuser-identifier) echo SUPERUSER_IDENTIFIER;; anthropic-api-key) echo ANTHROPIC_API_KEY;; anthropic-workspace-id) echo ANTHROPIC_WORKSPACE_ID;; openai-api-key) echo OPENAI_API_KEY;; gemini-api-key) echo GEMINI_API_KEY;; xai-api-key) echo XAI_API_KEY;; google-client-secret) echo GOOGLE_CLIENT_SECRET;; esac; }

BILLING_ACCOUNT=${BILLING_ACCOUNT:-}
PROJECT_NUMBER=$(gcloud projects describe "$PROJECT" --format='value(projectNumber)' 2>/dev/null || true)
RUN_URL=${RUN_URL:-https://$SERVICE-$PROJECT_NUMBER.$REGION.run.app}
# The address people use (a custom domain once mapped); the run.app address keeps working too
PUBLIC_URL=${PUBLIC_URL:-$RUN_URL}
DOMAIN=${DOMAIN:-}
SQL_CONN="$PROJECT:$REGION:$SQL_INSTANCE"
RUN_SA_EMAIL="$RUN_SA@$PROJECT.iam.gserviceaccount.com"
SCHED_SA_EMAIL="$SCHED_SA@$PROJECT.iam.gserviceaccount.com"

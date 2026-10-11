#!/usr/bin/env bash
# Serves the app on a custom domain (apex and www) straight from Cloud Run, with Google-managed
# certificates. The domain must first be verified for your account in Search Console
# (gcloud domains verify <domain>). Prints the DNS records to add at your registrar.
#
#   PROJECT=waytofinish DOMAIN=waytofinish.com ./deploy/map-domain.sh
set -euo pipefail
cd "$(dirname "$0")/.."
source deploy/config.sh
[ -n "$DOMAIN" ] || { echo "Set DOMAIN, e.g. DOMAIN=waytofinish.com"; exit 1; }
if ! gcloud domains list-user-verified --project "$PROJECT" --format='value(id)' | grep -qx "$DOMAIN"; then
  echo "$DOMAIN is not verified for $(gcloud config get-value account 2>/dev/null) yet. Run: gcloud domains verify $DOMAIN"; exit 1
fi
for d in "$DOMAIN" "www.$DOMAIN"; do
  gcloud beta run domain-mappings describe --domain "$d" --region "$REGION" --project "$PROJECT" >/dev/null 2>&1 ||
    gcloud beta run domain-mappings create --service "$SERVICE" --domain "$d" --region "$REGION" --project "$PROJECT" --quiet >/dev/null
done
echo "Add these records at your registrar (remove any parking A/AAAA/ALIAS/CNAME records for the same names):"
for d in "$DOMAIN" "www.$DOMAIN"; do
  gcloud beta run domain-mappings describe --domain "$d" --region "$REGION" --project "$PROJECT" --format=json |
    node -e "let s='';process.stdin.on('data',x=>s+=x).on('end',()=>{for(const r of JSON.parse(s).status.resourceRecords||[])console.log('  '+r.type.padEnd(6)+' host: '+(r.name||'(blank, the bare domain)').padEnd(26)+' value: '+r.rrdata)})"
done
echo "Certificates are issued automatically once DNS points here (usually 15-60 minutes)."
echo "Then: PROJECT=$PROJECT PUBLIC_URL=https://$DOMAIN ./deploy/deploy.sh"

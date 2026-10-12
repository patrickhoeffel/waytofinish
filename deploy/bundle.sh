#!/usr/bin/env bash
# Bundles the API server, the migration runner and the scheduled sync job into self-contained ESM
# files for the container. Workspace packages export TypeScript source, so bundling (rather than
# shipping tsx) keeps the image small and cold starts fast.
set -euo pipefail
cd "$(dirname "$0")/.."
OUT=deploy/dist
rm -rf "$OUT"; mkdir -p "$OUT"
node_modules/.bin/esbuild \
  server=apps/api/src/server.ts \
  migrate=packages/db/src/migrate.ts \
  sync-all=apps/api/src/jobs/sync-all.ts \
  compare-models=apps/api/src/jobs/compare-models.ts \
  --bundle --platform=node --target=node24 --format=esm --sourcemap \
  --outdir="$OUT" --out-extension:.js=.mjs \
  --external:pg-native --external:firebase-admin --external:'firebase-admin/*' \
  --external:@electric-sql/pglite --external:@electric-sql/pglite-pgvector --external:'@temporalio/*' \
  "--banner:js=import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" \
  --log-level=warning
cp -R packages/db/drizzle "$OUT/drizzle"
echo "bundled: $(ls "$OUT" | tr '\n' ' ')"

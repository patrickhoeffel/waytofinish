# One image for the web app, the admin console, the API, and the two jobs (migrate, sync-all).
# Built by Cloud Build (deploy/cloudbuild.yaml); no local Docker needed.

FROM node:26-slim AS build
WORKDIR /src
RUN npm install -g pnpm@11.9.0 --no-audit --no-fund
COPY . .
RUN pnpm install --frozen-lockfile
# Public web config (Firebase web keys are not secrets; access is enforced by the API)
ARG VITE_FIREBASE_API_KEY
ARG VITE_FIREBASE_AUTH_DOMAIN
ARG VITE_FIREBASE_PROJECT_ID
ARG VITE_FIREBASE_APP_ID
ARG VITE_APP_VERSION=0.0.0
ARG VITE_BUILD_SHA=dev
ARG VITE_ADMIN_URL=/admin/
ENV VITE_FIREBASE_API_KEY=$VITE_FIREBASE_API_KEY VITE_FIREBASE_AUTH_DOMAIN=$VITE_FIREBASE_AUTH_DOMAIN \
    VITE_FIREBASE_PROJECT_ID=$VITE_FIREBASE_PROJECT_ID VITE_FIREBASE_APP_ID=$VITE_FIREBASE_APP_ID \
    VITE_APP_VERSION=$VITE_APP_VERSION VITE_BUILD_SHA=$VITE_BUILD_SHA VITE_ADMIN_URL=$VITE_ADMIN_URL
RUN test -n "$VITE_FIREBASE_API_KEY" || (echo "VITE_FIREBASE_API_KEY is required: a deployed app must sign people in" && exit 1)
RUN pnpm -C apps/web build && ADMIN_BASE=/admin/ pnpm -C apps/admin build && ./deploy/bundle.sh

FROM node:26-slim
WORKDIR /app
ENV NODE_ENV=production API_HOST=0.0.0.0 API_PORT=8080 MIGRATIONS_DIR=/app/drizzle WEB_DIST=/app/web ADMIN_DIST=/app/admin
COPY deploy/runtime-package.json ./package.json
RUN npm install --omit=dev --no-audit --no-fund && npm cache clean --force
COPY --from=build /src/deploy/dist ./
COPY --from=build /src/apps/web/dist ./web
COPY --from=build /src/apps/admin/dist ./admin
USER node
EXPOSE 8080
CMD ["node", "--enable-source-maps", "server.mjs"]

# Weftotum

Weave the whole. An agentic task manager over a knowledge graph of your life.

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for decisions, the graph model and the trust model.

## Develop

```sh
pnpm install
cp .env.example .env            # cloud mode needs Postgres + Temporal; local mode needs nothing
pnpm db:generate                # drizzle migrations from packages/schema
WEFTOTUM_MODE=local pnpm -C apps/api dev      # API on :4017 with embedded PGlite
pnpm -C apps/web dev            # web on :5173 (proxies /api)
pnpm -C apps/admin dev          # admin on :5174
pnpm -C apps/worker dev         # Temporal worker (needs `temporal server start-dev`)
pnpm -C apps/mobile dev         # Expo
pnpm typecheck
pnpm e2e                        # Playwright: boots API (local mode) + web
```

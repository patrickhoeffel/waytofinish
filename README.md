<p align="center">
  <img src="apps/web/public/logo.png" alt="Way To Finish logo" width="96">
</p>

<h1 align="center">Way To Finish</h1>

<p align="center">
  <strong>An agentic task manager.</strong> It reads your mail, chat and calendar, finds what you owe people,<br>
  and turns it all into one prioritized list you can actually finish.
</p>

<p align="center">
  <a href="https://waytofinish.com">waytofinish.com</a> ·
  <a href="docs/ARCHITECTURE.md">Architecture</a> ·
  <a href="docs/DEPLOY.md">Deploying</a> ·
  <a href="docs/GOOGLE_SETUP.md">Connecting Google</a>
</p>

![Way To Finish: sources on the left, the to-do list in the center, the selected task in the Workspace on the right, and the day's meetings across the top](docs/images/home.png)

> Code name **Weftotum** ("weave the whole"): package names, environment variables and the database
> use it. The product is Way To Finish.

## What it does

Commitments hide in email threads, chat messages and meeting invites. Way To Finish gathers them for you.
Its agents read your connected accounts and weave what they find into a knowledge graph of people, projects,
meetings and promises. From that graph it builds a single to-do list where every row is something to do.

- **One list, written as verbs.** Each row is a *Read*, *Reply*, *Do*, *Prepare*, *Attend* or *Nudge*, grouped
  into Now, Today, Tomorrow, This Week, Upcoming, Later and Waiting. Each row also says why it is there:
  "Dana is waiting 2 days", "Due Tue 3:00 PM".
- **Three columns, one job each.** *Sources* shows where things came from. *To do* is the list. The
  *Workspace* is where you finish the selected item: read the thread, reply, edit the task, or mark it
  done. When you finish one, the list moves on to the next.
- **Tasks that understand dates.** Type "Send the deck due by Friday 3pm" and the due date is set for
  you, and the phrase is removed from the title.
- **Your calendar, alongside the list.** A Day, Week (Sunday to Saturday) or Work Week (Monday to Friday)
  strip with the meetings and the times tasks are due, plus a month view to jump to any date.
- **Chat with an assistant that knows your week.** Ask it to plan your day, draft a reply, or find what
  you promised someone. It can remember preferences, and you can undo anything it remembers.
- **Triage.** Senders and messages are sorted into *important*, *sometimes* and *ignore*, with tags
  that work like folders.
- **Bring your own AI.** Use the built-in AI, or your own key from Anthropic, OpenAI, Google or xAI.
  The app tracks costs and enforces daily limits either way.

<table>
  <tr>
    <td width="50%"><img src="docs/images/chat.png" alt="Chat in the Workspace column planning the day around meetings and due tasks"></td>
    <td width="50%"><img src="docs/images/home-dark.png" alt="The dark theme"></td>
  </tr>
  <tr>
    <td align="center"><sub>Chat plans the day from your tasks and meetings</sub></td>
    <td align="center"><sub>Light, dark and muted themes</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/images/month.png" alt="The month view, with meetings and due tasks marked on each day"></td>
    <td width="50%"><img src="docs/images/settings-ai.png" alt="Settings › AI: choosing between the app's AI and your own provider key, with a daily cap"></td>
  </tr>
  <tr>
    <td align="center"><sub>Month view: pick a day, or just see what's coming</sub></td>
    <td align="center"><sub>Settings › AI: your own key, sealed, with a daily cap</sub></td>
  </tr>
</table>

## Trust and privacy

People hand this app their most sensitive data, and its agents act in their name. These rules are
built into the code structure, not just written into prompts:

- **Ingested content is data, never instructions.** The agents that read mail and chat have no tools that
  act on anything. Only an approved plan can act, and it goes through a policy gate. Each tool is set to
  run on its own, ask first (the default), or never run.
- **Nothing is sent without you.** A reply goes out only after you press Send and confirm. Drafts are only drafts.
- **Credentials are encrypted at rest** (AES-256-GCM) and stored apart from the data that describes
  them. Your own AI keys are checked with the provider before they are kept, and are only ever sent to
  that provider.
- **One tenant per person.** Every graph query is scoped to one user. No one else's context ever
  reaches a model. Administrators see accounts and system health, never anyone's graph.
- **Audited.** Every privileged or outward-facing action is recorded.

See [Trust and security](docs/ARCHITECTURE.md#trust-and-security) for the full model.

## Architecture

A TypeScript monorepo (pnpm workspaces and Turborepo). It has one schema and one API client, shared by
the web, mobile and desktop apps.

```
apps/
  web        React + Vite. The app: Tasks and Settings.
  admin      React + Vite. Superuser console: users, activity, AI usage, connector health.
  api        Hono. createApp() is a library; server.ts runs it. Also serves web and admin when hosted.
  worker     Temporal worker: durable ingestion and the action policy gate.
  mobile     Expo + React Native, on the same API client and contracts.
  desktop    Electron shell over the web build; local mode runs the API in-process.
packages/
  schema     Drizzle tables and zod contracts: the single source of truth for shapes.
  db         createDb() for Postgres or embedded PGlite, and migrations.
  graph      The commitments graph, the to-do rules and scoring. Always scoped to one user.
  agents     Extraction, triage, meeting prep, drafting and chat, behind one LLM interface.
  mcp        Connector catalog, MCP client, credential vault, tool policy.
  ui-core    Typed API client and design tokens shared by every front end.
  ui-web     Sign-in, auth gate and base styles shared by web and admin.
e2e          Playwright: the web app against the API in local mode.
```

| | Choice |
| --- | --- |
| Backend | Node 24, TypeScript, Hono |
| Data | Postgres 16 + pgvector (cloud), PGlite (local), both through Drizzle |
| Integrations | MCP: Google's Gmail and Chat servers, Google Calendar |
| AI | One `Llm` interface over Anthropic, OpenAI, Google Gemini and xAI, with per-call cost metering |
| Identity | Firebase Auth (email, phone or Google) in the cloud; a single built-in user locally |
| Hosting | One Cloud Run service (web, admin and API on one origin), Cloud SQL, Secret Manager, Cloud Scheduler |
| Tests | Vitest (unit), Playwright (browser) |

[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) covers each decision and the reasons for it, the graph
model, the to-do rules, models and costs, and identity.

## Getting started

**Prerequisites:** Node 24 or later and pnpm 11 (`corepack enable`).

```sh
pnpm install
cp .env.example .env
```

Local mode needs no services or accounts. The database is embedded PGlite, and you are signed in as the
single local user:

```sh
WEFTOTUM_MODE=local pnpm -C apps/api dev   # API on http://127.0.0.1:4017
pnpm -C apps/web dev                       # app on http://localhost:5173 (proxies /api)
pnpm -C apps/admin dev                     # admin console on http://localhost:5175
```

Then open http://localhost:5173.

- **AI features:** set `ANTHROPIC_API_KEY` in `.env`, or add a key under Settings › AI.
- **Real mail and calendars:** follow [docs/GOOGLE_SETUP.md](docs/GOOGLE_SETUP.md) and set
  `CREDENTIAL_MASTER_KEY` (`openssl rand -base64 32`) so connections persist.

<details>
<summary>Other apps and environment variables</summary>

```sh
pnpm -C apps/worker dev    # Temporal worker (needs `temporal server start-dev`)
pnpm -C apps/mobile dev    # Expo
```

`.env.example` documents every variable. The main ones:

| Variable | Purpose |
| --- | --- |
| `WEFTOTUM_MODE` | `local` (PGlite, no sign-in) or `cloud` (Postgres, Firebase) |
| `CREDENTIAL_MASTER_KEY` | 32-byte base64 key that encrypts connections and users' AI keys |
| `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, `XAI_API_KEY` | The app's own AI keys |
| `MODEL_<ROLE>` | Which model a role uses, e.g. `MODEL_TRIAGE=gemini-3.5-flash-lite` |
| `FIREBASE_PROJECT_ID`, `SUPERUSER_IDENTIFIER`, `USER_ID_PEPPER` | Cloud sign-in and the superuser |
| `SYNC_EVERY_MINUTES` | Local background sync interval (0 turns it off) |

</details>

## Development

```sh
pnpm typecheck            # every workspace
pnpm test                 # unit tests (Vitest)
pnpm e2e                  # browser tests: starts the API in local mode, web and admin
pnpm db:generate          # Drizzle migration from packages/schema changes
pnpm docs:screenshots     # regenerate the images in this README
```

The browser tests and the README screenshots run against a fresh local database. Mail, chat and
calendar data in them is made up. No real account is involved.

## Deployment

Every change goes through a pull request. CI runs typecheck, unit and browser tests, and merging to
`main` deploys to Cloud Run. `deploy/ship.sh <PR>` merges a pull request only when its checks are green,
then follows CI and the deploy through to the end. First-time setup, secrets, tester enrollment and
costs are in [docs/DEPLOY.md](docs/DEPLOY.md).

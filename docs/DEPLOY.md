# Deploying Way To Finish for testers

The hosted app is a single Cloud Run service in a Google Cloud project under your personal account. It is kept apart from any work organization, and the scripts use the `personal` gcloud configuration. It serves the web
app, the admin console (under `/admin`) and the API from one origin, so there is no CORS, and streamed
chat replies are not buffered by a proxy. Postgres 16 with pgvector runs on Cloud SQL. Secrets live in
Secret Manager. Sign-in is Firebase Authentication, by email and password or by phone number with an
SMS code.

```
Browser ──► Cloud Run "waytofinish"  (web + /admin + /api)
                 │  Cloud SQL connector (unix socket)
                 ▼
            Cloud SQL Postgres 16 + pgvector
Cloud Scheduler (every 10 min) ──► Cloud Run Job "waytofinish-sync"   (mail, chat, calendar for every account)
deploy.sh ──► Cloud Run Job "waytofinish-migrate"                     (schema migrations, before each release)
```

## First time

1. Sign in to Google Cloud with the personal account. The session expires, so you may need to repeat this.
   Firebase is set up through its API using this same sign-in, so the Firebase CLI isn't needed:

   ```
   gcloud auth login patrick.hoeffel@gmail.com
   ```

2. Run the bootstrap. It creates the APIs, image registry, service accounts, the Cloud SQL instance,
   the database, the secrets, the Firebase web app and the sign-in providers. Your identifier becomes
   the superuser. It is stored as a secret and compared at sign-in.

   ```
   PROJECT=waytofinish BILLING_ACCOUNT=<id> SUPERUSER_IDENTIFIER=you@example.com ./deploy/bootstrap.sh
   ```

   Optional on the same command line: `ANTHROPIC_API_KEY=... ANTHROPIC_WORKSPACE_ID=...` turns on the AI
   features. `GOOGLE_CLIENT_ID=... GOOGLE_CLIENT_SECRET=...` is the project's own OAuth client and turns on
   the Gmail, Calendar and Chat connectors. Neither is read from `.env`, so keys from another account are
   never copied in by accident. Re-run the bootstrap later with just these to add them.

   To add or change keys later, run `PROJECT=waytofinish ./deploy/set-keys.sh`. It asks for each key
   with hidden input and stores it in Secret Manager, then redeploys. The keys it asks for:

   - Anthropic, plus the workspace ID
   - OpenAI
   - Google Gemini
   - xAI
   - the Google OAuth client

   The OpenAI, Gemini and xAI keys are the app's own. They're used only by agents whose model
   (`MODEL_<ROLE>`) belongs to that provider, and by the comparison job. Users can instead bring
   their own key in Settings › AI. Those keys are sealed in the database with
   `CREDENTIAL_MASTER_KEY`, so they need no deploy step.

   ```
   ```

3. In the Google Cloud console:
   - **OAuth client:** add `https://<service>-<project-number>.us-central1.run.app/api/setup/google/callback`. The bootstrap prints the exact address
     as a redirect URI.
   - **OAuth consent screen › Test users:** add each tester's Google account. Gmail scopes are
     restricted. While the app is in Testing, Google ends a tester's connection after 7 days, and they
     reconnect in Settings › Setup.
   - **Firebase:** phone sign-in needs the Blaze plan. Set the SMS region policy to the countries your
     testers are in.

4. Deploy: `PROJECT=waytofinish ./deploy/deploy.sh`

## Every release: merge to main

Releases run on GitHub Actions in `patrickhoeffel/waytofinish`, a private repo.

- **CI** (`.github/workflows/ci.yml`) runs on every pull request and every push to `main`: install,
  typecheck, build, unit tests, and the Playwright suite in local mode. It needs no secrets.
- **Deploy** (`.github/workflows/deploy.yml`) starts when CI passes on a push to `main`. It runs
  `deploy/deploy.sh` as the `waytofinish-deployer` service account, which does the following:
  1. Builds the image in Cloud Build, tagged with the commit.
  2. Runs migrations as a job.
  3. Rolls out the service and the sync job.
  4. Smoke-tests the deployment.

  You can also start it by hand from the Actions tab.
- **No Google key is stored in GitHub.** GitHub signs in through Workload Identity Federation: pool
  `github`, provider `github-oidc`. Google accepts the token only from this repository's `main`
  branch. App secrets stay in Secret Manager. The repository variables hold only public settings: the
  project, the public URL, the Firebase web config and the OAuth client ID.
- **Approval:** add required reviewers to the `production` environment in the repository settings.
  Each deploy then waits for approval.
- **Rollback:** re-run Deploy for an earlier commit, or send traffic back to the previous Cloud Run
  revision:

  ```
  gcloud run services update-traffic waytofinish --to-revisions=<revision>=100 --region us-central1 --project waytofinish
  ```

**Emergency deploy from your laptop.** The script refuses uncommitted changes unless you set
`ALLOW_DIRTY=1`:

```
PROJECT=waytofinish PUBLIC_URL=https://waytofinish.com ./deploy/deploy.sh
```

## Enrolling testers

Registration is invite-only (`REGISTRATION=invite`).
1. In the admin console at `/admin`, invite a tester by email or phone number and give them a label,
   such as "Sam". Only a keyed hash of the identifier is stored.
2. The tester opens the app, creates an account with that email or phone number, and verifies it.
3. Anyone else who signs up sees a "not on the tester list" screen.

## Costs

| Item | Roughly |
| --- | --- |
| Cloud SQL db-f1-micro, 10 GB | USD 10 a month |
| Cloud Run | Pennies at tester scale (scales to zero) |
| Cloud Scheduler | A few cents |
| SMS codes | Per message |
| Anthropic | Your key pays for every tester's extraction, triage, prep and chat, capped per tester per day (below) |

Invite only people you are happy to pay for.

## AI models and limits

These are environment variables on the service and the sync job. `deploy.sh` sets `AI_DAILY_LIMIT_USD`
(default 1.00, or whatever you export before running it). Add the others to `ENV_FLAGS` in
`deploy/deploy.sh` if you want them.

| Variable | Default | Effect |
| --- | --- | --- |
| `AI_DAILY_LIMIT_USD` | 1.00 | Each tester's AI allowance per UTC day |
| `AI_DAILY_LIMIT_SUPERUSER_USD` | none | Superusers' allowance (unset: no limit) |
| `AI_DAILY_LIMIT_TOTAL_USD` | none | A cap across everyone together |
| `MODEL_TRIAGE`, `MODEL_MODERATION` | `claude-haiku-5-5` | Background classification and chat safety checks |
| `MODEL_EXTRACTION` | `claude-sonnet-5-5` | Reading mail and chat into tasks |
| `MODEL_PREP`, `MODEL_FOLLOWUPS` | `claude-sonnet-5-5` | Meeting prep, follow-ups from notes |
| `MODEL_DRAFT`, `MODEL_CHAT` | `claude-opus-5-5` | Reply drafts, the chat assistant |

### Background sync

The sync job runs every ten minutes but skips anyone whose Settings › Preferences › **Sync in the
background** is off. `deploy.sh` sets `AUTO_SYNC_DEFAULT=off`, so on the hosted app it is off until
each person turns it on; the Sync button in the top bar works either way. Export
`AUTO_SYNC_DEFAULT=on` before deploying to make it on by default. Running locally it defaults to on.

Per-tester limits can also be set in Admin › Usage, which shows what each tester's AI use costs. Keep
the Anthropic workspace's own spend limit as the hard backstop.

## Secrets

| Secret | What it is |
| --- | --- |
| `waytofinish-database-url` | Cloud SQL connection string (generated password) |
| `waytofinish-credential-master-key` | AES-256-GCM key for connection tokens and encrypted contacts (generated) |
| `waytofinish-user-id-pepper` | HMAC key behind every user id (generated). **Never rotate it** |
| `waytofinish-anthropic-api-key`, `waytofinish-anthropic-workspace-id` | Optional, passed at bootstrap |
| `waytofinish-google-client-secret` | Optional, the project's own OAuth client |
| `waytofinish-superuser-identifier` | Your email or phone number |

The cloud keys are generated fresh and are never your local ones. Local data stays on your computer.

## Local development is unchanged

`WEFTOTUM_MODE=local` runs on PGlite with the single local identity. The API listens only on
127.0.0.1, and it refuses to start in that mode on any other address.

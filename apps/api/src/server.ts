import { serve } from '@hono/node-server'
import { createDb, dbConfigFromEnv } from '@weftotum/db'
import { MemoryVault, PostgresVault, googleConfigFromEnv, loadRootEnv, masterKeyFromEnv } from '@weftotum/mcp'
import { createApp } from './app'
import { CommitmentExtractor, MeetingPrepAgent, PROVIDERS, PROVIDER_IDS, setAiDb, setLlmKeyMaster, syncEveryone } from '@weftotum/agents'
import { mountWebApps } from './static'
import { FirebaseVerifier, LocalVerifier } from './auth/verifier'
import { planStartup } from './startup'
import { preferenceDefaultsFromEnv, setPreferenceDefaults } from '@weftotum/schema'

loadRootEnv()
setPreferenceDefaults(preferenceDefaultsFromEnv(process.env))
const config = dbConfigFromEnv()

// Decide before opening anything: an unsafe combination never gets as far as listening
const plan = planStartup(process.env, config.mode)
if (!plan.ok) {
  console.error(plan.error)
  process.exit(1)
}
for (const w of plan.warnings) console.warn(w)

const { db } = await createDb(config)
setAiDb(db)

const masterKey = process.env.CREDENTIAL_MASTER_KEY
const vault = masterKey ? new PostgresVault(db, masterKey) : new MemoryVault()
if (!masterKey) console.warn('CREDENTIAL_MASTER_KEY unset: credentials will not persist')
// Users' own AI keys are sealed with the same master key; without it they can't be kept
setLlmKeyMaster(masterKeyFromEnv())

const verifier = plan.identity === 'firebase' && plan.firebaseProject ? new FirebaseVerifier(plan.firebaseProject) : new LocalVerifier()

const corsOrigins = (process.env.CORS_ORIGINS ?? 'http://localhost:5173,http://localhost:5175').split(',')
const app = createApp(
  {
    db,
    vault,
    verifier,
    accounts: plan.accounts,
    superuserEmail: plan.accounts.superuserIdentifier,
    apiPublicUrl: process.env.API_PUBLIC_URL ?? `http://localhost:${process.env.API_PORT ?? 4017}`,
    webUrl: process.env.WEB_URL ?? 'http://localhost:5173',
    allowedReturnOrigins: corsOrigins,
    google: googleConfigFromEnv(),
  },
  { corsOrigins },
)
// In the container the built web app and admin console are served from here too (one origin)
mountWebApps(app, { webDir: process.env.WEB_DIST, adminDir: process.env.ADMIN_DIST })

const port = Number(process.env.API_PORT ?? process.env.PORT ?? 4017)
serve({ fetch: app.fetch, port, hostname: plan.host }, () =>
  console.log(`weftotum api (${config.mode}, ${plan.identity} identity${plan.identity === 'firebase' ? `, registration ${plan.accounts.registration}` : ''}) listening on ${plan.host}:${port}; google ${googleConfigFromEnv() ? 'configured' : 'not configured'}; AI keys: ${PROVIDER_IDS.filter((id) => process.env[PROVIDERS[id].envKey]).join(', ') || 'none'}`),
)

// The timed sync. In the cloud a scheduled Cloud Run Job does it (deploy/deploy.sh), so the server
// never does; running locally, this server does it itself. Accounts with "Sync in the background"
// off are skipped either way. SYNC_EVERY_MINUTES=0 turns the timer off.
const everyMinutes = Number(process.env.SYNC_EVERY_MINUTES ?? (plan.identity === 'local' ? 10 : 0))
if (everyMinutes > 0 && masterKey) {
  let running = false
  const tick = async () => {
    if (running) return
    running = true
    try {
      let extractor: CommitmentExtractor | undefined
      try { extractor = new CommitmentExtractor() } catch { extractor = undefined }
      let prepAgent: MeetingPrepAgent | undefined
      try { prepAgent = new MeetingPrepAgent() } catch { prepAgent = undefined }
      const r = await syncEveryone({ db, vault, extractor, prepAgent })
      if (r.connections) console.log(`timed sync: ${r.connections} connections, ${r.fetched} new, ${r.proposed} proposed, ${r.failed} failed`)
    } catch (err) {
      console.error(`timed sync failed: ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      running = false
    }
  }
  setInterval(() => void tick(), everyMinutes * 60_000).unref()
  console.log(`timed sync every ${everyMinutes} minutes`)
}

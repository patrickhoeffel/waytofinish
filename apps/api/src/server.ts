import { serve } from '@hono/node-server'
import { createDb, dbConfigFromEnv } from '@weftotum/db'
import { MemoryVault, PostgresVault, googleConfigFromEnv, loadRootEnv } from '@weftotum/mcp'
import { createApp } from './app'
import { setAiDb } from '@weftotum/agents'
import { mountWebApps } from './static'
import { FirebaseVerifier, LocalVerifier } from './auth/verifier'
import { planStartup } from './startup'

loadRootEnv()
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
  console.log(`weftotum api (${config.mode}, ${plan.identity} identity${plan.identity === 'firebase' ? `, registration ${plan.accounts.registration}` : ''}) listening on ${plan.host}:${port}; google ${googleConfigFromEnv() ? 'configured' : 'not configured'}; anthropic ${process.env.ANTHROPIC_API_KEY ? 'key set' : 'no key'}`),
)

import { serve } from '@hono/node-server'
import { createDb, dbConfigFromEnv } from '@weftotum/db'
import { MemoryVault, PostgresVault, googleConfigFromEnv, loadRootEnv } from '@weftotum/mcp'
import { createApp } from './app'
import { mountWebApps } from './static'
import { FirebaseVerifier, LocalVerifier } from './auth/verifier'

loadRootEnv()
const config = dbConfigFromEnv()
const { db } = await createDb(config)

const masterKey = process.env.CREDENTIAL_MASTER_KEY
const vault = masterKey ? new PostgresVault(db, masterKey) : new MemoryVault()
if (!masterKey) console.warn('CREDENTIAL_MASTER_KEY unset: credentials will not persist')

const firebaseProject = process.env.FIREBASE_PROJECT_ID
const verifier = config.mode === 'pglite' || !firebaseProject ? new LocalVerifier() : new FirebaseVerifier(firebaseProject)
if (verifier instanceof LocalVerifier && config.mode === 'postgres') {
  console.warn('FIREBASE_PROJECT_ID unset: running with the local single-user identity. Do not expose this to a network.')
}

const corsOrigins = (process.env.CORS_ORIGINS ?? 'http://localhost:5173,http://localhost:5175').split(',')
const app = createApp(
  {
    db,
    vault,
    verifier,
    superuserEmail: verifier instanceof LocalVerifier ? 'local@weftotum.local' : process.env.SUPERUSER_EMAIL,
    apiPublicUrl: process.env.API_PUBLIC_URL ?? `http://localhost:${process.env.API_PORT ?? 4017}`,
    webUrl: process.env.WEB_URL ?? 'http://localhost:5173',
    allowedReturnOrigins: corsOrigins,
    google: googleConfigFromEnv(),
  },
  { corsOrigins },
)
// In the container the built web app and admin console are served from here too (one origin)
mountWebApps(app, { webDir: process.env.WEB_DIST, adminDir: process.env.ADMIN_DIST })

const port = Number(process.env.API_PORT ?? 4017)
serve({ fetch: app.fetch, port }, () =>
  console.log(`weftotum api (${config.mode}) listening on :${port}; google ${googleConfigFromEnv() ? 'configured' : 'not configured'}; anthropic ${process.env.ANTHROPIC_API_KEY ? 'key set' : 'no key'}`),
)

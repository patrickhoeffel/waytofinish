import { serve } from '@hono/node-server'
import { createApp, LocalVerifier } from '@weftotum/api'
import { createDb } from '@weftotum/db'
import { MemoryVault } from '@weftotum/mcp'

/**
 * Local mode: the whole backend inside the desktop process.
 * - PGlite keeps the graph in `dataDir`, owned by the user, never leaving the machine.
 * - Identity is the fixed local user; there is no network sign-in.
 * - Credentials should use an OS keychain vault; MemoryVault is the placeholder until it exists.
 * - Temporal: the local job runner is the open question. Options are bundling the Temporal CLI dev
 *   server or an in-process scheduler for the local case. Not decided yet.
 */
export async function startLocal(dataDir: string): Promise<{ port: number }> {
  const { db } = await createDb({ mode: 'pglite', dataDir })
  const app = createApp({ db, vault: new MemoryVault(), verifier: new LocalVerifier(), superuserEmail: 'local@weftotum.local' })
  return new Promise((resolve) => {
    const server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' }, (info) => resolve({ port: info.port }))
    void server
  })
}

import { Hono } from 'hono'
import { MeetingPrepAgent, CommitmentExtractor, syncServers, userSources } from '@weftotum/agents'
import type { SyncAllResult, SyncStatus } from '@weftotum/schema'
import type { Deps } from '../deps'
import type { AppEnv } from '../auth/middleware'

/** One Google account is several connections (mail, chat, calendar): name it once */
const unique = (labels: string[]) => [...new Set(labels)].sort()

/** The Sync button: every one of your sources at once, and how current they are. */
export function syncRoutes(deps: Deps) {
  return new Hono<AppEnv>()
    .get('/', async (c) => {
      const { connected, needsSignIn } = await userSources(deps.db, c.get('user').id)
      // The oldest last sync is how current everything is; a source never synced makes it unknown
      const times = connected.map((s) => s.lastSyncedAt?.getTime() ?? null)
      const lastSyncedAt = times.length && times.every((t) => t !== null) ? new Date(Math.min(...(times as number[]))).toISOString() : null
      const view: SyncStatus = { lastSyncedAt, connections: connected.length, needsSignIn: unique(needsSignIn.map((s) => s.label)) }
      return c.json(view)
    })
    /** Sync mail, chat and calendars now. Works whether or not the timed sync is on. */
    .post('/', async (c) => {
      const user = c.get('user')
      const { connected, needsSignIn } = await userSources(deps.db, user.id)
      // Without Anthropic credentials calendars still sync; mail and chat say why they did not
      let extractor = deps.extractor
      if (!extractor) { try { extractor = new CommitmentExtractor() } catch { extractor = undefined } }
      let prepAgent = deps.prepAgent
      if (!prepAgent) { try { prepAgent = new MeetingPrepAgent() } catch { prepAgent = undefined } }
      const result = await syncServers({ db: deps.db, vault: deps.vault, servers: connected, extractor, prepAgent })
      const view: SyncAllResult = { ...result, needsSignIn: unique([...needsSignIn.map((s) => s.label), ...result.needsSignIn]) }
      await deps.audit(user.id, 'user', 'sync.manual', undefined, { connections: view.connections, failed: view.failed, fetched: view.fetched, proposed: view.proposed })
      return c.json(view)
    })
}

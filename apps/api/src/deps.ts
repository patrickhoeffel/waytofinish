import type { Db } from '@weftotum/db'
import { Graph } from '@weftotum/graph'
import type { CredentialVault } from '@weftotum/mcp'
import { auditEvents } from '@weftotum/schema'
import type { TokenVerifier } from './auth/verifier'

export type Deps = {
  db: Db
  vault: CredentialVault
  verifier: TokenVerifier
  superuserEmail?: string | undefined
  graphFor: (userId: string) => Graph
  audit: (userId: string | null, actor: string, event: string, target?: string, detail?: Record<string, unknown>) => Promise<void>
}

export function makeDeps(base: Pick<Deps, 'db' | 'vault' | 'verifier' | 'superuserEmail'>): Deps {
  return {
    ...base,
    graphFor: (userId) => new Graph(base.db, userId),
    audit: async (userId, actor, event, target, detail = {}) => {
      await base.db.insert(auditEvents).values({ userId, actor, event, target: target ?? null, detail })
    },
  }
}

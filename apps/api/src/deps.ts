import type { Db } from '@weftotum/db'
import { Graph } from '@weftotum/graph'
import type { CredentialVault, GoogleConfig } from '@weftotum/mcp'
import type { ChatAgent, CommitmentExtractor, MeetingPrepAgent, ReplyDrafter, TriageClassifier } from '@weftotum/agents'
import { auditEvents } from '@weftotum/schema'
import type { TokenVerifier } from './auth/verifier'

export type Deps = {
  db: Db
  vault: CredentialVault
  verifier: TokenVerifier
  superuserEmail?: string | undefined
  /** Public URL of this API, for OAuth redirect URIs */
  apiPublicUrl: string
  /** Where browsers go after OAuth when the flow did not say; also the allowed returnTo origins */
  webUrl: string
  allowedReturnOrigins: string[]
  /** Google OAuth client; null disables the Google connectors */
  google: GoogleConfig | null
  /** Injected in tests; otherwise built on demand from env */
  extractor?: Pick<CommitmentExtractor, 'extract'> | undefined
  drafter?: Pick<ReplyDrafter, 'draft'> | undefined
  /** Injected in tests; otherwise built per request (with the model when credentials exist) */
  triage?: TriageClassifier | undefined
  prepAgent?: Pick<MeetingPrepAgent, 'propose'> | undefined
  /** Injected in tests; otherwise one ChatAgent built from env on first use */
  chat?: Pick<ChatAgent, 'turn'> | undefined
  /** Chat messages per user per window (default 40 an hour) */
  chatLimit?: { max: number; windowMs: number } | undefined
  graphFor: (userId: string) => Graph
  audit: (userId: string | null, actor: string, event: string, target?: string, detail?: Record<string, unknown>) => Promise<void>
}

export type BaseDeps = Pick<Deps, 'db' | 'vault' | 'verifier' | 'superuserEmail'> &
  Partial<Pick<Deps, 'apiPublicUrl' | 'webUrl' | 'allowedReturnOrigins' | 'google' | 'extractor' | 'drafter' | 'triage' | 'prepAgent' | 'chat' | 'chatLimit'>>

export function makeDeps(base: BaseDeps): Deps {
  const webUrl = (base.webUrl ?? 'http://localhost:5173').replace(/\/$/, '')
  return {
    ...base,
    apiPublicUrl: (base.apiPublicUrl ?? 'http://localhost:4017').replace(/\/$/, ''),
    webUrl,
    allowedReturnOrigins: base.allowedReturnOrigins ?? [new URL(webUrl).origin],
    google: base.google ?? null,
    graphFor: (userId) => new Graph(base.db, userId),
    audit: async (userId, actor, event, target, detail = {}) => {
      await base.db.insert(auditEvents).values({ userId, actor, event, target: target ?? null, detail })
    },
  }
}

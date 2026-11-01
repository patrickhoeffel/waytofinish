import type { Db } from '@weftotum/db'
import { Graph } from '@weftotum/graph'
import type { CredentialVault, GoogleConfig } from '@weftotum/mcp'
import type { ChatAgent, CommitmentExtractor, Llm, MeetingPrepAgent, ProviderId, ReplyDrafter, TriageClassifier } from '@weftotum/agents'
import { auditEvents, type LlmKeyCheck } from '@weftotum/schema'
import type { TokenVerifier } from './auth/verifier'

/** How accounts are identified and who may register */
export type AccountConfig = {
  /** 'local': the single built-in user, no sign-in. 'cloud': Firebase identities. */
  mode: 'local' | 'cloud'
  /** USER_ID_PEPPER: the key for the identifier hash and the user id. Required in cloud mode. */
  pepper: Buffer | null
  /** CREDENTIAL_MASTER_KEY: seals the user's own contact. Without it the contact is not kept. */
  contactKey: Buffer | null
  /** REGISTRATION: invite (only invited identifiers), open (anyone), closed (nobody new) */
  registration: 'invite' | 'open' | 'closed'
  /** SUPERUSER_IDENTIFIER: the email or mobile number that is superuser; compared at sign-in, not stored */
  superuserIdentifier?: string | undefined
}

export type Deps = {
  accounts: AccountConfig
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
  /** Injected in tests: checks a user's AI key with its provider (default: a model listing) */
  checkLlmKey?: ((id: ProviderId, key: string) => Promise<LlmKeyCheck>) | undefined
  /** Injected in tests: the model wrapper, for whether the app's AI is set up */
  llm?: Llm | undefined
  /** Chat messages per user per window (default 40 an hour) */
  chatLimit?: { max: number; windowMs: number } | undefined
  graphFor: (userId: string) => Graph
  audit: (userId: string | null, actor: string, event: string, target?: string, detail?: Record<string, unknown>) => Promise<void>
}

export type BaseDeps = Pick<Deps, 'db' | 'vault' | 'verifier' | 'superuserEmail'> &
  Partial<Pick<Deps, 'accounts' | 'apiPublicUrl' | 'webUrl' | 'allowedReturnOrigins' | 'google' | 'extractor' | 'drafter' | 'triage' | 'prepAgent' | 'chat' | 'chatLimit' | 'checkLlmKey' | 'llm'>>

export function makeDeps(base: BaseDeps): Deps {
  const webUrl = (base.webUrl ?? 'http://localhost:5173').replace(/\/$/, '')
  return {
    ...base,
    // Tests and local runs: no pepper, anyone the verifier vouches for
    accounts: base.accounts ?? { mode: 'local', pepper: null, contactKey: null, registration: 'open', superuserIdentifier: base.superuserEmail },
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

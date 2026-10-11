import { randomBytes } from 'node:crypto'
import { and, eq, gt, lt } from 'drizzle-orm'
import { auth, type OAuthClientProvider, type OAuthDiscoveryState } from '@modelcontextprotocol/sdk/client/auth.js'
import type { OAuthClientInformationMixed, OAuthClientMetadata, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js'
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js'
import type { Db } from '@weftotum/db'
import { mcpServers, oauthFlows } from '@weftotum/schema'
import type { CredentialVault } from './vault'

const CLIENT_KIND = 'oauth_client'
const TOKENS_KIND = 'oauth_tokens'
const FLOW_TTL_MS = 10 * 60 * 1000

/** Per-flow scratch state that must survive the browser redirect. */
export interface FlowStore {
  readonly state: string
  getCodeVerifier(): Promise<string | undefined>
  setCodeVerifier(v: string): Promise<void>
  getDiscovery(): Promise<OAuthDiscoveryState | undefined>
  setDiscovery(d: OAuthDiscoveryState): Promise<void>
}

/**
 * The SDK drives the whole OAuth 2.1 dance (discovery, dynamic registration, PKCE, exchange,
 * refresh) through this interface. We supply storage and nothing else:
 *  - client registration and tokens go to the encrypted vault, per user and server
 *  - the PKCE verifier and discovery results go to the oauth_flows row for the current flow
 *  - "redirect the user" means "remember the URL so the API can hand it to the browser"
 * At runtime (no flow) the same class lets transports attach and refresh tokens on their own.
 */
export class WeftotumOAuthProvider implements OAuthClientProvider {
  authorizationUrl: URL | undefined

  constructor(
    private readonly o: { vault: CredentialVault; userId: string; serverId: string; redirectUrl: string; flow?: FlowStore },
  ) {}

  get redirectUrl() { return this.o.redirectUrl }

  get clientMetadata(): OAuthClientMetadata {
    return {
      redirect_uris: [this.o.redirectUrl],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      client_name: 'Way To Finish',
    }
  }

  state() {
    if (!this.o.flow) throw new Error('authorization can only start from the setup page')
    return this.o.flow.state
  }

  async clientInformation() {
    const s = await this.o.vault.get(this.o.userId, this.o.serverId, CLIENT_KIND)
    return s ? (JSON.parse(s.value) as OAuthClientInformationMixed) : undefined
  }
  async saveClientInformation(info: OAuthClientInformationMixed) {
    await this.o.vault.put(this.o.userId, this.o.serverId, { kind: CLIENT_KIND, value: JSON.stringify(info) })
  }

  async tokens() {
    const s = await this.o.vault.get(this.o.userId, this.o.serverId, TOKENS_KIND)
    return s ? (JSON.parse(s.value) as OAuthTokens) : undefined
  }
  async saveTokens(tokens: OAuthTokens) {
    const expiresAt = tokens.expires_in ? new Date(Date.now() + tokens.expires_in * 1000) : null
    await this.o.vault.put(this.o.userId, this.o.serverId, { kind: TOKENS_KIND, value: JSON.stringify(tokens), expiresAt })
  }

  async redirectToAuthorization(url: URL) { this.authorizationUrl = url }

  async saveCodeVerifier(v: string) {
    if (!this.o.flow) throw new Error('no authorization in progress')
    await this.o.flow.setCodeVerifier(v)
  }
  async codeVerifier() {
    const v = await this.o.flow?.getCodeVerifier()
    if (!v) throw new Error('no authorization in progress')
    return v
  }

  async saveDiscoveryState(d: OAuthDiscoveryState) { await this.o.flow?.setDiscovery(d) }
  async discoveryState() { return this.o.flow?.getDiscovery() }

  async invalidateCredentials(scope: 'all' | 'client' | 'tokens' | 'verifier' | 'discovery') {
    if (scope === 'all' || scope === 'client') await this.o.vault.remove(this.o.userId, this.o.serverId, CLIENT_KIND)
    if (scope === 'all' || scope === 'tokens') await this.o.vault.remove(this.o.userId, this.o.serverId, TOKENS_KIND)
  }
}

function dbFlowStore(db: Db, flowId: string, state: string): FlowStore {
  const row = async () => (await db.select().from(oauthFlows).where(eq(oauthFlows.id, flowId)).limit(1))[0]
  return {
    state,
    getCodeVerifier: async () => (await row())?.codeVerifier ?? undefined,
    setCodeVerifier: async (v) => { await db.update(oauthFlows).set({ codeVerifier: v }).where(eq(oauthFlows.id, flowId)) },
    getDiscovery: async () => ((await row())?.discovery as OAuthDiscoveryState | null | undefined) ?? undefined,
    setDiscovery: async (d) => { await db.update(oauthFlows).set({ discovery: d }).where(eq(oauthFlows.id, flowId)) },
  }
}

export type OAuthDeps = { db: Db; vault: CredentialVault; redirectUrl: string; fetchFn?: FetchLike }

/**
 * Step 1, from the setup page. Returns the URL to send the browser to, or `authorized` if valid
 * tokens already exist for this server.
 */
export async function beginAuthorization(
  deps: OAuthDeps,
  o: { userId: string; serverId: string; serverUrl: string; returnTo?: string },
): Promise<{ authorizationUrl: string } | { authorized: true }> {
  const state = randomBytes(24).toString('base64url')
  const [flowRow] = await deps.db
    .insert(oauthFlows)
    .values({ userId: o.userId, serverId: o.serverId, state, returnTo: o.returnTo ?? null, expiresAt: new Date(Date.now() + FLOW_TTL_MS) })
    .returning()
  if (!flowRow) throw new Error('could not start authorization')

  const provider = new WeftotumOAuthProvider({ ...deps, userId: o.userId, serverId: o.serverId, flow: dbFlowStore(deps.db, flowRow.id, state) })
  const result = await auth(provider, { serverUrl: o.serverUrl, ...(deps.fetchFn ? { fetchFn: deps.fetchFn } : {}) })
  if (result === 'AUTHORIZED') {
    await deps.db.delete(oauthFlows).where(eq(oauthFlows.id, flowRow.id))
    return { authorized: true }
  }
  if (!provider.authorizationUrl) throw new Error('authorization server did not provide a redirect')
  return { authorizationUrl: provider.authorizationUrl.toString() }
}

/**
 * Step 2, from the browser redirect. Looks the flow up by `state`, exchanges the code (with the
 * stored PKCE verifier) for tokens, stores them in the vault, and discards the flow.
 */
export async function completeAuthorization(
  deps: OAuthDeps,
  o: { state: string; code: string },
): Promise<{ userId: string; serverId: string; returnTo: string | null }> {
  const [row] = await deps.db
    .select({ flow: oauthFlows, endpoint: mcpServers.endpoint })
    .from(oauthFlows)
    .innerJoin(mcpServers, eq(mcpServers.id, oauthFlows.serverId))
    .where(and(eq(oauthFlows.state, o.state), gt(oauthFlows.expiresAt, new Date())))
    .limit(1)
  if (!row) throw new Error('unknown or expired authorization')
  const { flow, endpoint } = row

  const provider = new WeftotumOAuthProvider({ ...deps, userId: flow.userId, serverId: flow.serverId, flow: dbFlowStore(deps.db, flow.id, flow.state) })
  try {
    const result = await auth(provider, { serverUrl: endpoint, authorizationCode: o.code, ...(deps.fetchFn ? { fetchFn: deps.fetchFn } : {}) })
    if (result !== 'AUTHORIZED') throw new Error('token exchange did not complete')
  } finally {
    await deps.db.delete(oauthFlows).where(eq(oauthFlows.id, flow.id))
  }
  return { userId: flow.userId, serverId: flow.serverId, returnTo: flow.returnTo }
}

/** Housekeeping for a scheduled job: drop expired flows. */
export async function pruneExpiredFlows(db: Db) {
  await db.delete(oauthFlows).where(lt(oauthFlows.expiresAt, new Date()))
}

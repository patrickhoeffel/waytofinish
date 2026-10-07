import { createHash, randomBytes } from 'node:crypto'
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js'
import type { CredentialVault } from './vault'

/**
 * Google sign-in for Google connectors. Google's OAuth server does not support dynamic client
 * registration, so the MCP SDK's generic flow cannot be used against it. Weftotum holds one Google
 * OAuth client (GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET), runs authorization-code + PKCE itself,
 * and stores one refresh token per connected Google account in the vault. At call time it mints a
 * short-lived access token and sends it to Google's official MCP server as a bearer.
 */

export const GOOGLE_KIND = 'google_oauth'

/**
 * Scopes Google documents for its official MCP servers. They include some write scopes
 * (gmail.compose for drafts, chat.messages.create for sending), because the servers expose those
 * tools. Holding a scope is not permission to use it: every tool defaults to "ask me first" in
 * tool_policies, and the performAction gate enforces that.
 */
export const GOOGLE_SCOPES: Record<string, string[]> = {
  gmail: ['https://www.googleapis.com/auth/gmail.readonly', 'https://www.googleapis.com/auth/gmail.compose'],
  'google-chat': [
    'https://www.googleapis.com/auth/chat.spaces.readonly',
    'https://www.googleapis.com/auth/chat.memberships.readonly',
    'https://www.googleapis.com/auth/chat.messages.readonly',
    'https://www.googleapis.com/auth/chat.messages.create',
    'https://www.googleapis.com/auth/chat.users.readstate',
  ],
  // Read-only for now: enough for the calendar strip. Scheduling will need calendar.events.
  'google-calendar': ['https://www.googleapis.com/auth/calendar.readonly'],
}
const IDENTITY_SCOPES = ['openid', 'email', 'profile']

/** Google's official remote MCP servers (Streamable HTTP, OAuth bearer). */
export const GOOGLE_MCP_ENDPOINT: Record<string, string> = {
  gmail: 'https://gmailmcp.googleapis.com/mcp/v1',
  'google-chat': 'https://chatmcp.googleapis.com/mcp/v1',
  'google-calendar': 'https://calendarmcp.googleapis.com/mcp/v1',
}

export type GoogleConfig = { clientId: string; clientSecret: string }

export function googleConfigFromEnv(env: Record<string, string | undefined> = process.env): GoogleConfig | null {
  const clientId = env.GOOGLE_CLIENT_ID
  const clientSecret = env.GOOGLE_CLIENT_SECRET
  return clientId && clientSecret ? { clientId, clientSecret } : null
}

export type StoredGoogleTokens = {
  access_token: string
  refresh_token: string
  /** epoch ms */
  expires_at: number
  scope: string
  email: string
  /** Google account display name, when the profile scope returned one */
  name?: string
}

export function pkcePair() {
  const verifier = randomBytes(32).toString('base64url')
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  return { verifier, challenge }
}

export function googleAuthUrl(cfg: GoogleConfig, o: { slug: string; redirectUri: string; state: string; codeChallenge: string; loginHint?: string }) {
  const scopes = GOOGLE_SCOPES[o.slug]
  if (!scopes) throw new Error(`no Google scopes for ${o.slug}`)
  const u = new URL('https://accounts.google.com/o/oauth2/v2/auth')
  u.searchParams.set('client_id', cfg.clientId)
  u.searchParams.set('redirect_uri', o.redirectUri)
  u.searchParams.set('response_type', 'code')
  u.searchParams.set('scope', [...IDENTITY_SCOPES, ...scopes].join(' '))
  u.searchParams.set('state', o.state)
  u.searchParams.set('code_challenge', o.codeChallenge)
  u.searchParams.set('code_challenge_method', 'S256')
  // offline + consent: always return a refresh token. select_account: pick among several accounts.
  u.searchParams.set('access_type', 'offline')
  u.searchParams.set('prompt', 'consent select_account')
  if (o.loginHint) u.searchParams.set('login_hint', o.loginHint)
  return u.toString()
}

type TokenResponse = { access_token: string; expires_in: number; refresh_token?: string; scope: string; id_token?: string; token_type: string }

async function tokenRequest(fetchFn: FetchLike, body: Record<string, string>): Promise<TokenResponse> {
  const res = await fetchFn('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body).toString(),
  })
  const json = (await res.json()) as TokenResponse & { error?: string; error_description?: string }
  if (!res.ok || json.error) throw new GoogleAuthError(json.error ?? `token endpoint ${res.status}`, json.error_description)
  return json
}

export class GoogleAuthError extends Error {
  constructor(public readonly code: string, description?: string) {
    super(description ? `${code}: ${description}` : code)
  }
}

/** Exchange the authorization code. Returns tokens plus the signed-in account's email. */
export async function exchangeGoogleCode(
  cfg: GoogleConfig,
  o: { code: string; codeVerifier: string; redirectUri: string; fetchFn?: FetchLike },
): Promise<StoredGoogleTokens> {
  const fetchFn = o.fetchFn ?? fetch
  const t = await tokenRequest(fetchFn, {
    grant_type: 'authorization_code',
    code: o.code,
    code_verifier: o.codeVerifier,
    redirect_uri: o.redirectUri,
    client_id: cfg.clientId,
    client_secret: cfg.clientSecret,
  })
  if (!t.refresh_token) throw new GoogleAuthError('no_refresh_token', 'Google did not return a refresh token')
  const info = await fetchFn('https://openidconnect.googleapis.com/v1/userinfo', { headers: { authorization: `Bearer ${t.access_token}` } })
  const { email, name } = (await info.json()) as { email?: string; name?: string }
  if (!email) throw new GoogleAuthError('no_email', 'could not read the account email')
  return { access_token: t.access_token, refresh_token: t.refresh_token, expires_at: Date.now() + t.expires_in * 1000, scope: t.scope, email, ...(name ? { name } : {}) }
}

export async function saveGoogleTokens(vault: CredentialVault, userId: string, serverId: string, t: StoredGoogleTokens) {
  await vault.put(userId, serverId, { kind: GOOGLE_KIND, value: JSON.stringify(t), expiresAt: new Date(t.expires_at) })
}

export async function loadGoogleTokens(vault: CredentialVault, userId: string, serverId: string): Promise<StoredGoogleTokens | null> {
  const s = await vault.get(userId, serverId, GOOGLE_KIND)
  return s ? (JSON.parse(s.value) as StoredGoogleTokens) : null
}

/**
 * A valid access token for this connection, refreshing if it expires within a minute.
 * `invalid_grant` means the user revoked access or (in Google's testing mode) the 7-day refresh
 * token lifetime ran out; the caller should mark the connection as needing sign-in again.
 */
export async function googleAccessToken(
  vault: CredentialVault,
  userId: string,
  serverId: string,
  o: { config?: GoogleConfig | null; fetchFn?: FetchLike } = {},
): Promise<string | null> {
  const t = await loadGoogleTokens(vault, userId, serverId)
  if (!t) return null
  if (t.expires_at - Date.now() > 60_000) return t.access_token
  const cfg = o.config ?? googleConfigFromEnv()
  if (!cfg) throw new GoogleAuthError('not_configured', 'GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are not set')
  const r = await tokenRequest(o.fetchFn ?? fetch, {
    grant_type: 'refresh_token',
    refresh_token: t.refresh_token,
    client_id: cfg.clientId,
    client_secret: cfg.clientSecret,
  })
  const next: StoredGoogleTokens = { ...t, access_token: r.access_token, expires_at: Date.now() + r.expires_in * 1000, scope: r.scope ?? t.scope }
  await saveGoogleTokens(vault, userId, serverId, next)
  return next.access_token
}

/** The signed-in account's display name, for connections made before it was recorded. */
export async function googleProfileName(token: string, fetchFn: FetchLike = fetch): Promise<string | null> {
  const res = await fetchFn('https://openidconnect.googleapis.com/v1/userinfo', { headers: { authorization: `Bearer ${token}` } })
  if (!res.ok) return null
  return ((await res.json()) as { name?: string }).name ?? null
}

const GOOGLE_HOSTS = /(^|\.)(meet|calendar|mail|chat|docs|drive)\.google\.com$/

/**
 * Opens a Google link as a specific signed-in account. Browsers are often signed in to several Google
 * accounts; without `authuser` Google picks the default one, so a Meet invite on a work calendar can
 * join as a personal account. Non-Google links (Zoom, Teams) are returned unchanged.
 */
export function asGoogleAccount(url: string | null | undefined, email: string | null | undefined): string | null {
  if (!url) return null
  if (!email || !email.includes('@')) return url
  try {
    const u = new URL(url)
    if (!GOOGLE_HOSTS.test(u.hostname)) return url
    u.searchParams.set('authuser', email)
    return u.toString()
  } catch {
    return url
  }
}

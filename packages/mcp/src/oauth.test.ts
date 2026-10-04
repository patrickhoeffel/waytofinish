import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDb, type Db } from '@weftotum/db'
import { mcpServers, oauthFlows, users } from '@weftotum/schema'
import { MemoryVault } from './vault'
import { beginAuthorization, completeAuthorization } from './oauth'

const MCP = 'https://mcp.example.test/mcp'
const AS = 'https://auth.example.test'
const REDIRECT = 'http://localhost:4017/api/setup/oauth/callback'

/** A minimal OAuth 2.1 authorization server, enough for discovery, registration and exchange. */
const seen: { tokenBody?: URLSearchParams; registration?: unknown } = {}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const fakeFetch = async (input: string | URL, init?: RequestInit): Promise<Response> => {
  const url = new URL(input.toString())
  if (url.pathname.includes('oauth-protected-resource')) return json({ resource: MCP, authorization_servers: [AS] })
  if (url.pathname.includes('oauth-authorization-server')) {
    return json({
      issuer: AS,
      authorization_endpoint: `${AS}/authorize`,
      token_endpoint: `${AS}/token`,
      registration_endpoint: `${AS}/register`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
    })
  }
  if (url.pathname.endsWith('/register')) {
    seen.registration = JSON.parse(String(init?.body))
    return json({ client_id: 'weftotum-client', ...(seen.registration as object) }, 201)
  }
  if (url.pathname.endsWith('/token')) {
    seen.tokenBody = new URLSearchParams(String(init?.body))
    return json({ access_token: 'access-123', token_type: 'bearer', refresh_token: 'refresh-456', expires_in: 3600 })
  }
  return new Response('not found', { status: 404 })
}

describe('MCP OAuth 2.1 flow', () => {
  let db: Db
  let close: () => Promise<void>
  let userId: string
  let serverId: string
  const vault = new MemoryVault()

  beforeAll(async () => {
    ;({ db, close } = await createDb({ mode: 'pglite', dataDir: 'memory://' }))
    const [u] = await db.insert(users).values({ authUid: 'test', email: 'test@example.test' }).returning()
    userId = u!.id
    const [s] = await db
      .insert(mcpServers)
      .values({ userId, label: 'Fake', transport: 'streamable_http', endpoint: MCP })
      .returning()
    serverId = s!.id
  })
  afterAll(() => close())

  it('registers, redirects with PKCE, exchanges the code and stores tokens', async () => {
    const deps = { db, vault, redirectUrl: REDIRECT, fetchFn: fakeFetch }

    const begun = await beginAuthorization(deps, { userId, serverId, serverUrl: MCP, returnTo: 'http://localhost:5173/setup' })
    expect('authorizationUrl' in begun).toBe(true)
    const authUrl = new URL((begun as { authorizationUrl: string }).authorizationUrl)
    expect(authUrl.origin + authUrl.pathname).toBe(`${AS}/authorize`)
    expect(authUrl.searchParams.get('client_id')).toBe('weftotum-client')
    expect(authUrl.searchParams.get('redirect_uri')).toBe(REDIRECT)
    expect(authUrl.searchParams.get('code_challenge_method')).toBe('S256')
    expect(authUrl.searchParams.get('code_challenge')).toBeTruthy()
    const state = authUrl.searchParams.get('state')!
    expect(state).toBeTruthy()
    expect((seen.registration as { redirect_uris: string[] }).redirect_uris).toEqual([REDIRECT])

    const flows = await db.select().from(oauthFlows)
    expect(flows).toHaveLength(1)
    expect(flows[0]!.codeVerifier).toBeTruthy()

    const done = await completeAuthorization(deps, { state, code: 'the-code' })
    expect(done).toEqual({ userId, serverId, returnTo: 'http://localhost:5173/setup' })
    expect(seen.tokenBody!.get('grant_type')).toBe('authorization_code')
    expect(seen.tokenBody!.get('code')).toBe('the-code')
    expect(seen.tokenBody!.get('code_verifier')).toBe(flows[0]!.codeVerifier)

    const tokens = await vault.get(userId, serverId, 'oauth_tokens')
    expect(JSON.parse(tokens!.value).access_token).toBe('access-123')
    expect(await db.select().from(oauthFlows)).toHaveLength(0)
  })

  it('rejects an unknown state', async () => {
    await expect(completeAuthorization({ db, vault, redirectUrl: REDIRECT, fetchFn: fakeFetch }, { state: 'nope', code: 'x' })).rejects.toThrow(/unknown or expired/)
  })

  it('reports already authorized when tokens exist', async () => {
    const begun = await beginAuthorization({ db, vault, redirectUrl: REDIRECT, fetchFn: fakeFetch }, { userId, serverId, serverUrl: MCP })
    expect(begun).toEqual({ authorized: true })
    expect(await db.select().from(oauthFlows)).toHaveLength(0)
  })
})

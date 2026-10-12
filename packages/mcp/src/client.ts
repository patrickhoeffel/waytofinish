import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js'
import type { AdvertisedTool, McpTransport } from '@weftotum/schema'
import { oauthRedirectUrl } from './config'
import { googleAccessToken } from './google'
import { WeftotumOAuthProvider } from './oauth'
import type { CredentialVault } from './vault'

export type ServerRef = { id: string; userId: string; transport: McpTransport; endpoint: string }

/**
 * Opens an MCP session to one configured server.
 *  - A Google connection or a pasted API key goes in the Authorization header as a bearer.
 *  - Otherwise the SDK's OAuth provider attaches the stored access token and refreshes it when the
 *    server says 401. If there are no tokens at all, the connect fails with UnauthorizedError and the
 *    setup page must run the Authorize flow.
 * stdio transport is reserved for local mode, where the desktop shell spawns the process.
 */
export async function connect(server: ServerRef, vault: CredentialVault, opts: { redirectUrl?: string } = {}): Promise<Client> {
  const client = new Client({ name: 'weftotum', version: '0.0.1' })
  // Bearer, in order of preference: a Google access token (minted from the stored refresh token),
  // a pasted API key, otherwise the MCP OAuth provider.
  const bearer = (await googleAccessToken(vault, server.userId, server.id)) ?? (await vault.get(server.userId, server.id, 'api_key'))?.value ?? null
  const requestInit: RequestInit = bearer ? { headers: { Authorization: `Bearer ${bearer}` } } : {}
  const authProvider = bearer
    ? undefined
    : new WeftotumOAuthProvider({ vault, userId: server.userId, serverId: server.id, redirectUrl: opts.redirectUrl ?? oauthRedirectUrl() })
  const url = new URL(server.endpoint)
  switch (server.transport) {
    case 'streamable_http':
      await client.connect(new StreamableHTTPClientTransport(url, { requestInit, authProvider }))
      break
    case 'sse':
      await client.connect(new SSEClientTransport(url, { requestInit, authProvider }))
      break
    case 'stdio':
      throw new Error('stdio transport is only available in local mode (desktop shell)')
  }
  return client
}

/** Handshake and list tools. Used by the setup page's "test connection" and cached on the server row. */
export async function probe(server: ServerRef, vault: CredentialVault, opts: { redirectUrl?: string } = {}): Promise<AdvertisedTool[]> {
  const client = await connect(server, vault, opts)
  try {
    const { tools } = await client.listTools()
    return tools.map((t) => ({ name: t.name, ...(t.description ? { description: t.description } : {}) }))
  } finally {
    await client.close()
  }
}

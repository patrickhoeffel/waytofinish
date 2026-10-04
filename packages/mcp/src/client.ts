import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js'
import type { AdvertisedTool, McpTransport } from '@weftotum/schema'
import type { CredentialVault } from './vault'

export type ServerRef = { id: string; userId: string; transport: McpTransport; endpoint: string }

/**
 * Opens an MCP session to one configured server, attaching the user's stored credential.
 * stdio transport is reserved for local mode, where the desktop shell spawns the process.
 */
export async function connect(server: ServerRef, vault: CredentialVault): Promise<Client> {
  const client = new Client({ name: 'weftotum', version: '0.0.1' })
  const cred = (await vault.get(server.userId, server.id, 'oauth2')) ?? (await vault.get(server.userId, server.id, 'api_key'))
  const headers: Record<string, string> = cred ? { Authorization: `Bearer ${cred.value}` } : {}
  const url = new URL(server.endpoint)
  switch (server.transport) {
    case 'streamable_http':
      await client.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers } }))
      break
    case 'sse':
      await client.connect(new SSEClientTransport(url, { requestInit: { headers } }))
      break
    case 'stdio':
      throw new Error('stdio transport is only available in local mode (desktop shell)')
  }
  return client
}

/** Handshake and list tools. Used by the setup page's "test connection" and cached on the server row. */
export async function probe(server: ServerRef, vault: CredentialVault): Promise<AdvertisedTool[]> {
  const client = await connect(server, vault)
  try {
    const { tools } = await client.listTools()
    return tools.map((t) => ({ name: t.name, ...(t.description ? { description: t.description } : {}) }))
  } finally {
    await client.close()
  }
}

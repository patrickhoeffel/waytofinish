/** Public URL of the API, as the browser and OAuth servers see it. */
export const apiPublicUrl = (env: Record<string, string | undefined> = process.env) =>
  (env.API_PUBLIC_URL ?? 'http://localhost:4017').replace(/\/$/, '')

/** The single OAuth redirect URI registered with every MCP authorization server. */
export const oauthRedirectUrl = (env?: Record<string, string | undefined>) => `${apiPublicUrl(env)}/api/setup/oauth/callback`

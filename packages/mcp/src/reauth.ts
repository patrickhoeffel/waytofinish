import { eq } from 'drizzle-orm'
import type { Db } from '@weftotum/db'
import { mcpServers } from '@weftotum/schema'
import { GoogleAuthError } from './google'

/**
 * Google refused to refresh a stored sign-in: it was revoked, it expired (seven days while the
 * OAuth app is in Testing), or it was issued to a different OAuth client than the one configured.
 * Only signing in again fixes these, so they are reported as such rather than as server errors.
 */
export const isReauthError = (err: unknown): err is GoogleAuthError =>
  err instanceof GoogleAuthError && ['invalid_grant', 'unauthorized_client', 'invalid_client'].includes(err.code)

export const NEEDS_SIGN_IN = 'Google no longer accepts this sign-in. Choose "Sign in again" to reconnect.'

/** Marks the connection so Settings › Setup shows "Sign in again" instead of "connected". */
export async function markNeedsSignIn(db: Db, serverId: string): Promise<void> {
  await db.update(mcpServers).set({ status: 'error', lastError: NEEDS_SIGN_IN, updatedAt: new Date() }).where(eq(mcpServers.id, serverId))
}

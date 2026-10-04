import { eq } from 'drizzle-orm'
import type { MiddlewareHandler } from 'hono'
import type { Db } from '@weftotum/db'
import { users } from '@weftotum/schema'
import type { TokenVerifier } from './verifier'

export type CurrentUser = { id: string; email: string; role: 'user' | 'superuser' }

export type AppEnv = { Variables: { user: CurrentUser } }

/**
 * Verifies the bearer token, then finds or creates the matching `users` row.
 * Self-registration works by signing in with Firebase for the first time: the row is created on
 * first request. The first account ever created becomes the superuser if SUPERUSER_EMAIL matches.
 */
export function requireUser(db: Db, verifier: TokenVerifier, superuserEmail?: string): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const header = c.req.header('authorization')
    const token = header?.startsWith('Bearer ') ? header.slice(7) : undefined
    const identity = await verifier.verify(token)
    if (!identity) return c.json({ error: 'unauthenticated' }, 401)

    let [row] = await db.select().from(users).where(eq(users.authUid, identity.uid)).limit(1)
    if (!row) {
      const role = superuserEmail && identity.email.toLowerCase() === superuserEmail.toLowerCase() ? 'superuser' : 'user'
      ;[row] = await db
        .insert(users)
        .values({ authUid: identity.uid, email: identity.email, role })
        .onConflictDoNothing()
        .returning()
      if (!row) [row] = await db.select().from(users).where(eq(users.authUid, identity.uid)).limit(1)
    }
    if (!row) return c.json({ error: 'user lookup failed' }, 500)
    if (row.disabledAt) return c.json({ error: 'account disabled' }, 403)

    c.set('user', { id: row.id, email: row.email, role: row.role })
    await next()
  }
}

export const requireSuperuser: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (c.get('user').role !== 'superuser') return c.json({ error: 'forbidden' }, 403)
  await next()
}

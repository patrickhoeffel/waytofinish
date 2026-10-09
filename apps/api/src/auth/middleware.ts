import { and, eq, isNull } from 'drizzle-orm'
import type { MiddlewareHandler } from 'hono'
import { sealString } from '@weftotum/mcp'
import { invites, users, type AccessCode } from '@weftotum/schema'
import type { Deps } from '../deps'
import { identifierHash, normalizeIdentifier, detectKind, sameIdentifier, userIdFor } from './identity'
import type { Identity } from './verifier'

export type CurrentUser = {
  id: string
  role: 'user' | 'superuser'
  kind: 'email' | 'phone' | null
  /** How this request signed in: password, phone, google.com, local */
  provider: string
}

export type AppEnv = { Variables: { user: CurrentUser } }

const MESSAGES: Record<AccessCode, string> = {
  unauthenticated: 'Sign in to continue.',
  not_invited: "You're not on the tester list yet. Ask the person who invited you to add you.",
  verify_email: 'Verify your email address first: open the link we sent you.',
  registration_closed: 'New accounts are not being accepted right now.',
  account_disabled: 'This account has been disabled.',
}
const deny = (code: AccessCode) => ({ error: code, message: MESSAGES[code] })

/** Is this identity the configured superuser (SUPERUSER_IDENTIFIER, or legacy SUPERUSER_EMAIL)? */
function isSuperuser(identity: Identity, configured: string | undefined): boolean {
  if (!configured) return false
  const kind = detectKind(configured)
  const normal = normalizeIdentifier(kind, configured)
  return !!normal && kind === identity.kind && identity.verified && sameIdentifier(normal, identity.identifier)
}

/**
 * Verifies the bearer token, then finds or creates the matching `users` row.
 *
 * Cloud mode: the user id is derived from a keyed hash of the identifier (see identity.ts), and the
 * identifier itself is stored only sealed. Lookup is by provider uid first; failing that, a verified
 * identity whose hash matches an existing account takes it over (the person re-registered with the
 * same email or number). Otherwise a new account is made if REGISTRATION allows: invite (the hash
 * must be on the invite list), open, or closed. The configured superuser may always register.
 *
 * Email-and-password accounts must verify their address before anything works; phone numbers are
 * proven by SMS code, and Google accounts arrive verified.
 */
export function requireUser(deps: Pick<Deps, 'db' | 'verifier' | 'accounts' | 'superuserEmail'>): MiddlewareHandler<AppEnv> {
  const { db, verifier, accounts } = deps
  const superuser = accounts.superuserIdentifier ?? deps.superuserEmail
  return async (c, next) => {
    const header = c.req.header('authorization')
    const token = header?.startsWith('Bearer ') ? header.slice(7) : undefined
    const identity = await verifier.verify(token)
    if (!identity) return c.json(deny('unauthenticated'), 401)
    if (identity.provider === 'password' && !identity.verified) return c.json(deny('verify_email'), 403)

    let [row] = await db.select().from(users).where(eq(users.authUid, identity.uid)).limit(1)

    if (!row && !accounts.pepper) {
      // Local mode (and tests): no keyed ids, the identity's email is the record
      const role = isSuperuser(identity, superuser) ? 'superuser' : 'user'
      ;[row] = await db.insert(users).values({ authUid: identity.uid, email: identity.identifier, identifierKind: identity.kind, role }).onConflictDoNothing().returning()
      if (!row) [row] = await db.select().from(users).where(eq(users.authUid, identity.uid)).limit(1)
    }

    if (!row && accounts.pepper) {
      const hash = identifierHash(accounts.pepper, identity.kind, identity.identifier)
      // Same verified identifier, new provider account: it is the same person
      if (identity.verified) {
        const [existing] = await db.select().from(users).where(eq(users.identifierHash, hash)).limit(1)
        if (existing) [row] = await db.update(users).set({ authUid: identity.uid, updatedAt: new Date() }).where(eq(users.id, existing.id)).returning()
      }
      if (!row) {
        const boss = isSuperuser(identity, superuser)
        let invited = false
        if (!boss) {
          if (accounts.registration === 'closed') return c.json(deny('registration_closed'), 403)
          if (accounts.registration === 'invite') {
            const [inv] = await db.select().from(invites).where(eq(invites.identifierHash, hash)).limit(1)
            if (!inv) return c.json(deny('not_invited'), 403)
            invited = true
          }
        }
        const id = userIdFor(accounts.pepper, identity.kind, identity.identifier)
        ;[row] = await db.insert(users).values({
          id,
          authUid: identity.uid,
          email: null,
          identifierKind: identity.kind,
          identifierHash: hash,
          contactEnc: accounts.contactKey ? sealString(accounts.contactKey, identity.identifier) : null,
          displayName: identity.displayName?.trim() || null,
          role: boss ? 'superuser' : 'user',
        }).onConflictDoNothing().returning()
        if (!row) [row] = await db.select().from(users).where(eq(users.authUid, identity.uid)).limit(1)
        if (row && invited) await db.update(invites).set({ usedAt: new Date(), usedBy: row.id }).where(and(eq(invites.identifierHash, hash), isNull(invites.usedAt)))
      }
    }
    if (!row) return c.json({ error: 'user lookup failed' }, 500)
    if (row.disabledAt) return c.json(deny('account_disabled'), 403)
    // The configured superuser is promoted at sign-in, even on an account made before it was set
    if (row.role !== 'superuser' && isSuperuser(identity, superuser)) {
      ;[row] = await db.update(users).set({ role: 'superuser', updatedAt: new Date() }).where(eq(users.id, row.id)).returning()
      if (!row) return c.json({ error: 'user lookup failed' }, 500)
    }

    c.set('user', { id: row.id, role: row.role, kind: (row.identifierKind as 'email' | 'phone' | null) ?? identity.kind, provider: identity.provider })
    await next()
  }
}

export const requireSuperuser: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (c.get('user').role !== 'superuser') return c.json({ error: 'forbidden' }, 403)
  await next()
}

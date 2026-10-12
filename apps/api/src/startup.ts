import { masterKeyFromEnv } from '@weftotum/mcp'
import type { AccountConfig } from './deps'
import { pepperFromBase64 } from './auth/identity'

export type StartupPlan =
  | { ok: true; host: string; identity: 'local' | 'firebase'; firebaseProject: string | null; accounts: AccountConfig; warnings: string[] }
  | { ok: false; error: string }

/** 127.0.0.1, any 127.x, ::1 and localhost: reachable only from this computer */
export function isLoopback(host: string): boolean {
  const h = host.trim().toLowerCase().replace(/^\[|\]$/g, '')
  return h === 'localhost' || h === '::1' || /^127(\.\d{1,3}){3}$/.test(h)
}

/**
 * Decides how the API may start, from the environment. The rules that keep it from leaking:
 *  - It listens on API_HOST, default 127.0.0.1. Containers set 0.0.0.0.
 *  - The local identity (no sign-in, one user who is superuser) only ever listens on loopback.
 *  - Cloud mode (a Postgres DATABASE_URL) without FIREBASE_PROJECT_ID is that same local identity, so
 *    it too refuses anything but loopback; there is no silent fallback any more.
 *  - Firebase identities need USER_ID_PEPPER (the user id key) and CREDENTIAL_MASTER_KEY.
 */
export function planStartup(env: Record<string, string | undefined>, dbMode: 'postgres' | 'pglite'): StartupPlan {
  const host = env.API_HOST?.trim() || '127.0.0.1'
  const loopback = isLoopback(host)
  const firebaseProject = dbMode === 'postgres' ? env.FIREBASE_PROJECT_ID?.trim() || null : null
  const warnings: string[] = []

  if (!firebaseProject) {
    if (!loopback) {
      return { ok: false, error: dbMode === 'postgres'
        ? `Refusing to start: FIREBASE_PROJECT_ID is unset, so there would be no sign-in, and API_HOST=${host} is reachable from other machines. Set FIREBASE_PROJECT_ID, or listen on 127.0.0.1.`
        : `Refusing to start: local mode has no sign-in, so it only listens on this computer, and API_HOST=${host} is not loopback.` }
    }
    if (dbMode === 'postgres') warnings.push('FIREBASE_PROJECT_ID unset: the single local identity, listening on loopback only.')
    let contactKey: Buffer | null = null
    try { contactKey = masterKeyFromEnv(env) } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) } }
    return { ok: true, host, identity: 'local', firebaseProject: null, warnings, accounts: { mode: 'local', pepper: null, contactKey, registration: 'open', superuserIdentifier: 'local@weftotum.local' } }
  }

  if (!env.USER_ID_PEPPER) return { ok: false, error: 'Refusing to start: USER_ID_PEPPER is required with Firebase sign-in (base64 of at least 32 random bytes; never change it once users exist).' }
  if (!env.CREDENTIAL_MASTER_KEY) return { ok: false, error: 'Refusing to start: CREDENTIAL_MASTER_KEY is required with Firebase sign-in.' }
  let pepper: Buffer, contactKey: Buffer | null
  try { pepper = pepperFromBase64(env.USER_ID_PEPPER); contactKey = masterKeyFromEnv(env) } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) } }
  const reg = (env.REGISTRATION?.trim() || 'invite').toLowerCase()
  if (reg !== 'invite' && reg !== 'open' && reg !== 'closed') return { ok: false, error: `REGISTRATION must be invite, open or closed, not "${env.REGISTRATION}".` }
  const superuserIdentifier = env.SUPERUSER_IDENTIFIER?.trim() || env.SUPERUSER_EMAIL?.trim() || undefined
  if (!superuserIdentifier) warnings.push('SUPERUSER_IDENTIFIER unset: nobody will be superuser, so nobody can invite testers.')
  if (reg === 'open') warnings.push('REGISTRATION=open: anyone who signs up gets an account.')
  return { ok: true, host, identity: 'firebase', firebaseProject, warnings, accounts: { mode: 'cloud', pepper, contactKey, registration: reg, superuserIdentifier } }
}

import { createHmac, timingSafeEqual } from 'node:crypto'

export type IdentifierKind = 'email' | 'phone'

/**
 * Normalises what someone signs in with. Emails are trimmed and lowercased (the whole address; no
 * provider-specific dot or plus folding). Mobile numbers must be E.164 (+ then 8 to 15 digits);
 * spaces, dashes, dots and brackets are dropped first. Returns null for anything else.
 */
export function normalizeIdentifier(kind: IdentifierKind, raw: string): string | null {
  if (kind === 'email') {
    const e = raw.trim().toLowerCase()
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) && e.length <= 254 ? e : null
  }
  const p = raw.trim().replace(/[\s\-.()]/g, '')
  return /^\+[1-9]\d{7,14}$/.test(p) ? p : null
}

/** Email if it has an @, otherwise a mobile number */
export function detectKind(raw: string): IdentifierKind {
  return raw.includes('@') ? 'email' : 'phone'
}

/** USER_ID_PEPPER as a key: base64 of at least 32 random bytes. Never rotate it. */
export function pepperFromBase64(base64: string): Buffer {
  const key = Buffer.from(base64, 'base64')
  if (key.length < 32) throw new Error('USER_ID_PEPPER must decode to at least 32 bytes')
  return key
}

/**
 * The keyed one-way hash of an identifier: HMAC-SHA256(pepper, "kind:identifier"). Keyed because an
 * unkeyed hash of a phone number or email can be reversed by hashing every candidate; without the
 * pepper (kept in the secret store, never in the database) the hash says nothing.
 */
export function identifierDigest(pepper: Buffer, kind: IdentifierKind, identifier: string): Buffer {
  return createHmac('sha256', pepper).update(`${kind}:${identifier}`, 'utf8').digest()
}

export const identifierHash = (pepper: Buffer, kind: IdentifierKind, identifier: string) => identifierDigest(pepper, kind, identifier).toString('hex')

/**
 * The user id: a UUIDv8 (RFC 9562, custom layout) made from the first 16 bytes of the digest, so
 * every existing uuid column and foreign key keeps working. Same identifier, same pepper, same id.
 */
export function userIdFor(pepper: Buffer, kind: IdentifierKind, identifier: string): string {
  const b = Buffer.from(identifierDigest(pepper, kind, identifier).subarray(0, 16))
  b[6] = (b[6]! & 0x0f) | 0x80 // version 8
  b[8] = (b[8]! & 0x3f) | 0x80 // RFC 9562 variant
  const h = b.toString('hex')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}

/** Compares two identifiers without leaking timing */
export function sameIdentifier(a: string, b: string): boolean {
  const x = Buffer.from(a), y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}

/** For showing someone who an account is without spelling it out: p•••@example.com, +1•••••4567 */
export function maskIdentifier(kind: IdentifierKind, identifier: string): string {
  if (kind === 'email') {
    const [local = '', domain = ''] = identifier.split('@')
    return `${local.slice(0, 1)}•••@${domain}`
  }
  const cc = identifier.match(/^\+\d/)?.[0] ?? '+'
  return `${cc}•••••${identifier.slice(-4)}`
}

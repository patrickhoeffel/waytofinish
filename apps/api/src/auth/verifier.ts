import { normalizeIdentifier, type IdentifierKind } from './identity'

/**
 * Identity comes from outside the app. In cloud mode that is Firebase Auth: the client signs in
 * with Firebase (email and password, a mobile number, or Google) and sends the ID token; we verify
 * it here. In local mode there is exactly one person and no network identity, so the verifier
 * returns the fixed local identity.
 */
export type Identity = {
  /** The identity provider's id for the account (Firebase uid); random, not personal data */
  uid: string
  kind: IdentifierKind
  /** Normalised: email lowercased, mobile number in E.164 */
  identifier: string
  /** Email verified, or a phone number proven by SMS code */
  verified: boolean
  /** How they signed in: password, phone, google.com, local */
  provider: string
  displayName?: string | null
}

export interface TokenVerifier {
  verify(bearerToken: string | undefined): Promise<Identity | null>
}

export const LOCAL_IDENTITY: Identity = { uid: 'local', kind: 'email', identifier: 'local@weftotum.local', verified: true, provider: 'local' }

export class LocalVerifier implements TokenVerifier {
  async verify(): Promise<Identity> {
    return LOCAL_IDENTITY
  }
}

/** Turns verified Firebase token claims into an Identity; exported for tests */
export function identityFromClaims(d: { uid: string; email?: string; email_verified?: boolean; phone_number?: string; name?: string; firebase?: { sign_in_provider?: string } }): Identity | null {
  const provider = d.firebase?.sign_in_provider ?? 'unknown'
  // A phone sign-in names the number; anything else is identified by its email
  if (provider === 'phone' || (!d.email && d.phone_number)) {
    const phone = d.phone_number ? normalizeIdentifier('phone', d.phone_number) : null
    return phone ? { uid: d.uid, kind: 'phone', identifier: phone, verified: true, provider, displayName: d.name ?? null } : null
  }
  const email = d.email ? normalizeIdentifier('email', d.email) : null
  if (!email) return null
  return { uid: d.uid, kind: 'email', identifier: email, verified: d.email_verified ?? false, provider, displayName: d.name ?? null }
}

/** Firebase Admin SDK verifier. Lazy-loaded so local mode never imports firebase-admin. */
export class FirebaseVerifier implements TokenVerifier {
  private app: Promise<import('firebase-admin/app').App> | undefined
  constructor(private readonly projectId: string) {}

  private async init() {
    if (!this.app) {
      this.app = (async () => {
        const { initializeApp, getApps, applicationDefault } = await import('firebase-admin/app')
        return getApps()[0] ?? initializeApp({ projectId: this.projectId, credential: applicationDefault() })
      })()
    }
    return this.app
  }

  async verify(bearerToken: string | undefined): Promise<Identity | null> {
    if (!bearerToken) return null
    const { getAuth } = await import('firebase-admin/auth')
    try {
      // checkRevoked: a disabled or signed-out-everywhere account stops working at once
      const decoded = await getAuth(await this.init()).verifyIdToken(bearerToken, true)
      return identityFromClaims(decoded as Parameters<typeof identityFromClaims>[0])
    } catch {
      return null
    }
  }
}

/**
 * Identity comes from outside the app. In cloud mode that is Firebase Auth: the client signs in
 * with Firebase and sends the ID token; we verify it here and map the uid to a `users` row.
 * In local mode there is exactly one person and no network identity, so the verifier returns the
 * fixed local uid.
 */
export type Identity = { uid: string; email: string; emailVerified: boolean }

export interface TokenVerifier {
  verify(bearerToken: string | undefined): Promise<Identity | null>
}

export class LocalVerifier implements TokenVerifier {
  async verify(): Promise<Identity> {
    return { uid: 'local', email: 'local@weftotum.local', emailVerified: true }
  }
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
      const decoded = await getAuth(await this.init()).verifyIdToken(bearerToken, true)
      if (!decoded.email) return null
      return { uid: decoded.uid, email: decoded.email, emailVerified: decoded.email_verified ?? false }
    } catch {
      return null
    }
  }
}

import { initializeApp, type FirebaseApp } from 'firebase/app'
import {
  GoogleAuthProvider,
  browserLocalPersistence,
  createUserWithEmailAndPassword,
  getAuth,
  onAuthStateChanged,
  setPersistence,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut as fbSignOut,
  type Auth,
  type User,
} from 'firebase/auth'
import { useEffect, useState } from 'react'
import { ApiClient } from '@weftotum/ui-core'

/**
 * Identity for the web clients. Firebase Auth when configured; otherwise the app runs against the
 * API's local single-user identity with no token at all (local mode, e2e, first-run development).
 */
export type FirebaseWebConfig = { apiKey: string; authDomain: string; projectId: string; appId: string }

export function firebaseConfigFrom(env: Record<string, string | undefined>): FirebaseWebConfig | null {
  const apiKey = env.VITE_FIREBASE_API_KEY
  if (!apiKey) return null
  return {
    apiKey,
    authDomain: env.VITE_FIREBASE_AUTH_DOMAIN ?? `${env.VITE_FIREBASE_PROJECT_ID}.firebaseapp.com`,
    projectId: env.VITE_FIREBASE_PROJECT_ID ?? '',
    appId: env.VITE_FIREBASE_APP_ID ?? '',
  }
}

export type Session = { uid: string; email: string | null; displayName: string | null }

let app: FirebaseApp | undefined
let auth: Auth | undefined

/** Call once at startup. Returns the API client wired to send the current user's ID token. */
export function initWebAuth(config: FirebaseWebConfig | null, apiBaseUrl = ''): ApiClient {
  if (config) {
    app = initializeApp(config)
    auth = getAuth(app)
    void setPersistence(auth, browserLocalPersistence)
  }
  return new ApiClient(apiBaseUrl, async () => (auth?.currentUser ? auth.currentUser.getIdToken() : null))
}

export const isAuthConfigured = () => auth !== undefined

export function useSession(): { session: Session | null; loading: boolean } {
  const [state, setState] = useState<{ session: Session | null; loading: boolean }>({
    session: null,
    loading: auth !== undefined,
  })
  useEffect(() => {
    if (!auth) return
    return onAuthStateChanged(auth, (u) => setState({ session: u ? toSession(u) : null, loading: false }))
  }, [])
  return state
}

const toSession = (u: User): Session => ({ uid: u.uid, email: u.email, displayName: u.displayName })

function need(): Auth {
  if (!auth) throw new Error('Firebase is not configured')
  return auth
}

export const signInWithGoogle = () => signInWithPopup(need(), new GoogleAuthProvider())
export const signInWithEmail = (email: string, password: string) => signInWithEmailAndPassword(need(), email, password)
export const signUpWithEmail = (email: string, password: string) => createUserWithEmailAndPassword(need(), email, password)
export const signOut = () => fbSignOut(need())

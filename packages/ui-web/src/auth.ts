import { initializeApp, type FirebaseApp } from 'firebase/app'
import {
  EmailAuthProvider,
  GoogleAuthProvider,
  RecaptchaVerifier,
  browserLocalPersistence,
  createUserWithEmailAndPassword,
  deleteUser,
  getAuth,
  onIdTokenChanged,
  reauthenticateWithCredential,
  reauthenticateWithPopup,
  sendEmailVerification,
  sendPasswordResetEmail,
  setPersistence,
  signInWithEmailAndPassword,
  signInWithPhoneNumber,
  signInWithPopup,
  signOut as fbSignOut,
  type Auth,
  type ConfirmationResult,
  type User,
} from 'firebase/auth'
import { useEffect, useState } from 'react'
import { ApiClient } from '@weftotum/ui-core'

/**
 * Identity for the web clients. Firebase Auth when configured: email and password (verified), a
 * mobile number (SMS code), or Google. Otherwise the app runs against the API's local single-user
 * identity with no token at all (local mode, e2e, first-run development).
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

export type Session = {
  uid: string
  email: string | null
  phone: string | null
  displayName: string | null
  emailVerified: boolean
  /** password, phone, google.com */
  provider: string
}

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

/** The signed-in session. Follows token changes too, so verifying an email updates it. */
export function useSession(): { session: Session | null; loading: boolean; refresh: () => Promise<void> } {
  const [state, setState] = useState<{ session: Session | null; loading: boolean }>({
    session: null,
    loading: auth !== undefined,
  })
  useEffect(() => {
    if (!auth) return
    return onIdTokenChanged(auth, (u) => setState({ session: u ? toSession(u) : null, loading: false }))
  }, [])
  const refresh = async () => {
    const u = auth?.currentUser
    if (!u) return
    await u.reload()
    await u.getIdToken(true)
    setState({ session: toSession(u), loading: false })
  }
  return { ...state, refresh }
}

const providerOf = (u: User) => u.providerData[0]?.providerId ?? (u.phoneNumber ? 'phone' : 'password')
const toSession = (u: User): Session => ({ uid: u.uid, email: u.email, phone: u.phoneNumber, displayName: u.displayName, emailVerified: u.emailVerified, provider: providerOf(u) })

function need(): Auth {
  if (!auth) throw new Error('Firebase is not configured')
  return auth
}

export const signInWithGoogle = () => signInWithPopup(need(), new GoogleAuthProvider())
export const signInWithEmail = (email: string, password: string) => signInWithEmailAndPassword(need(), email.trim(), password)

/** Creates an email-and-password account and sends the verification email */
export async function signUpWithEmail(email: string, password: string) {
  const cred = await createUserWithEmailAndPassword(need(), email.trim(), password)
  await sendEmailVerification(cred.user)
  return cred
}
export const resendVerification = async () => { const u = need().currentUser; if (u) await sendEmailVerification(u) }
export const sendPasswordReset = (email: string) => sendPasswordResetEmail(need(), email.trim())

/**
 * Starts a phone sign-in: an invisible reCAPTCHA bound to the element with this id, then an SMS
 * code. Returns the confirmation to finish with confirmPhoneCode.
 */
let recaptcha: RecaptchaVerifier | undefined
export async function startPhoneSignIn(phoneE164: string, buttonId: string): Promise<ConfirmationResult> {
  const a = need()
  recaptcha?.clear()
  recaptcha = new RecaptchaVerifier(a, buttonId, { size: 'invisible' })
  try {
    return await signInWithPhoneNumber(a, phoneE164, recaptcha)
  } catch (e) {
    recaptcha.clear()
    recaptcha = undefined
    throw e
  }
}
export const confirmPhoneCode = (c: ConfirmationResult, code: string) => c.confirm(code.trim())

export const signOut = () => fbSignOut(need())

/**
 * Deletes the sign-in account (after the API has deleted the data). Firebase wants a recent sign-in
 * for this: Google accounts get a popup, password accounts the password you pass; anything else (a
 * phone sign-in) is asked to sign in again and retry.
 */
export async function deleteSignInAccount(password?: string): Promise<'deleted' | 'needs-password' | 'sign-in-again'> {
  const u = need().currentUser
  if (!u) return 'deleted'
  try {
    await deleteUser(u)
    return 'deleted'
  } catch (e) {
    if (codeOf(e) !== 'auth/requires-recent-login') throw e
    const provider = providerOf(u)
    if (provider === 'google.com') await reauthenticateWithPopup(u, new GoogleAuthProvider())
    else if (provider === 'password' && u.email) {
      if (!password) return 'needs-password'
      await reauthenticateWithCredential(u, EmailAuthProvider.credential(u.email, password))
    } else return 'sign-in-again'
    await deleteUser(u)
    return 'deleted'
  }
}

export const codeOf = (err: unknown) => (typeof err === 'object' && err && 'code' in err ? String((err as { code: unknown }).code) : '')

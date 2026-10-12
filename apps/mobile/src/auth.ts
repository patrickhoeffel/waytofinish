import AsyncStorage from '@react-native-async-storage/async-storage'
import { initializeApp, type FirebaseApp } from 'firebase/app'
import * as fbAuth from 'firebase/auth'
import { ApiClient } from '@weftotum/ui-core'

/**
 * Firebase Auth on React Native. The RN build of firebase/auth exports getReactNativePersistence,
 * but the package's public type declarations are the web ones, so it is reached through a cast.
 * Google sign-in on native needs expo-auth-session and is a follow-up; email/password works today.
 */
const rn = fbAuth as unknown as { getReactNativePersistence: (storage: typeof AsyncStorage) => fbAuth.Persistence }

export type FirebaseConfig = { apiKey: string; authDomain: string; projectId: string; appId: string }

export function firebaseConfigFromEnv(): FirebaseConfig | null {
  const apiKey = process.env.EXPO_PUBLIC_FIREBASE_API_KEY
  if (!apiKey) return null
  const projectId = process.env.EXPO_PUBLIC_FIREBASE_PROJECT_ID ?? ''
  return {
    apiKey,
    projectId,
    authDomain: process.env.EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN ?? `${projectId}.firebaseapp.com`,
    appId: process.env.EXPO_PUBLIC_FIREBASE_APP_ID ?? '',
  }
}

let app: FirebaseApp | undefined
let auth: fbAuth.Auth | undefined

export function initMobileAuth(config: FirebaseConfig | null, apiBaseUrl: string): ApiClient {
  if (config) {
    app = initializeApp(config)
    auth = fbAuth.initializeAuth(app, { persistence: rn.getReactNativePersistence(AsyncStorage) })
  }
  return new ApiClient(apiBaseUrl, async () => (auth?.currentUser ? auth.currentUser.getIdToken() : null))
}

export const isAuthConfigured = () => auth !== undefined
export const onSession = (cb: (user: fbAuth.User | null) => void) => (auth ? fbAuth.onAuthStateChanged(auth, cb) : () => {})
const need = () => { if (!auth) throw new Error('Firebase is not configured'); return auth }
export const signInWithEmail = (email: string, password: string) => fbAuth.signInWithEmailAndPassword(need(), email, password)
export const signUpWithEmail = (email: string, password: string) => fbAuth.createUserWithEmailAndPassword(need(), email, password)
export const signOut = () => fbAuth.signOut(need())

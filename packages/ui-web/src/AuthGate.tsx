import { useState, type FormEvent, type ReactNode } from 'react'
import { isAuthConfigured, signInWithEmail, signInWithGoogle, signOut, signUpWithEmail, useSession, type Session } from './auth'

/**
 * Wraps the app. With Firebase configured it shows the sign-in screen until there is a session.
 * Without Firebase it renders children at once against the local identity.
 */
export function AuthGate({ children, title }: { children: (ctx: { session: Session | null; signOut: (() => Promise<void>) | null }) => ReactNode; title: string }) {
  const { session, loading } = useSession()
  if (!isAuthConfigured()) return <>{children({ session: null, signOut: null })}</>
  if (loading) return <p className="muted shell">Signing in…</p>
  if (!session) return <SignIn title={title} />
  return <>{children({ session, signOut })}</>
}

export function SignIn({ title }: { title: string }) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [mode, setMode] = useState<'in' | 'up'>('in')
  const [error, setError] = useState<string | null>(null)

  async function submit(e: FormEvent) {
    e.preventDefault()
    setError(null)
    try {
      if (mode === 'in') await signInWithEmail(email, password)
      else await signUpWithEmail(email, password)
    } catch (err) {
      setError(friendly(err))
    }
  }

  return (
    <main className="shell" style={{ maxWidth: 420 }}>
      <h1>{title}</h1>
      <p className="muted">Sign in to continue. Your data is yours; this only proves who you are.</p>
      <div className="card">
        <button className="primary" style={{ width: '100%' }} onClick={() => signInWithGoogle().catch((err) => setError(friendly(err)))}>
          Continue with Google
        </button>
      </div>
      <form className="card" onSubmit={submit}>
        <label className="muted" htmlFor="email">Email</label>
        <input id="email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} style={{ width: '100%', marginBottom: 8 }} />
        <label className="muted" htmlFor="password">Password</label>
        <input id="password" type="password" autoComplete={mode === 'in' ? 'current-password' : 'new-password'} required minLength={8} value={password} onChange={(e) => setPassword(e.target.value)} style={{ width: '100%', marginBottom: 12 }} />
        <div className="row">
          <button className="primary" type="submit">{mode === 'in' ? 'Sign in' : 'Create account'}</button>
          <button type="button" onClick={() => setMode(mode === 'in' ? 'up' : 'in')}>
            {mode === 'in' ? 'New here? Create an account' : 'Have an account? Sign in'}
          </button>
        </div>
        {error && <p className="muted" role="alert" style={{ color: 'var(--danger)' }}>{error}</p>}
      </form>
    </main>
  )
}

function friendly(err: unknown): string {
  const code = typeof err === 'object' && err && 'code' in err ? String((err as { code: unknown }).code) : ''
  switch (code) {
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
      return 'That email and password do not match.'
    case 'auth/email-already-in-use':
      return 'An account with that email already exists. Sign in instead.'
    case 'auth/weak-password':
      return 'Use a longer password.'
    case 'auth/popup-closed-by-user':
      return 'Sign-in window was closed.'
    default:
      return err instanceof Error ? err.message : 'Sign-in failed.'
  }
}

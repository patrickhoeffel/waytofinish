import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import type { ConfirmationResult } from 'firebase/auth'
import { ApiError } from '@weftotum/ui-core'
import type { AccessCode } from '@weftotum/schema'
import {
  codeOf, confirmPhoneCode, isAuthConfigured, resendVerification, sendPasswordReset, signInWithEmail, signInWithGoogle,
  signOut, signUpWithEmail, startPhoneSignIn, useSession, type Session,
} from './auth'

const GOOGLE_SIGN_IN = (import.meta as { env?: Record<string, string | undefined> }).env?.VITE_AUTH_GOOGLE === '1'

type GateCtx = { session: Session | null; signOut: (() => Promise<void>) | null }

/**
 * Wraps the app. With Firebase configured it shows sign-in until there is a session, then the
 * verify-your-email step for new password accounts, then asks the API (`check`) whether this
 * account may come in: not invited, registration closed or disabled each get a clear screen.
 * Without Firebase it renders children at once against the local identity.
 */
export function AuthGate({ children, title, check }: { children: (ctx: GateCtx) => ReactNode; title: string; check?: () => Promise<unknown> }) {
  const { session, loading, refresh } = useSession()
  const [access, setAccess] = useState<{ state: 'checking' | 'ok' | 'blocked'; code?: AccessCode | null; message?: string }>({ state: 'checking' })
  const needsVerify = !!session && session.provider === 'password' && !session.emailVerified

  useEffect(() => {
    if (!isAuthConfigured() || !session || needsVerify) return
    if (!check) { setAccess({ state: 'ok' }); return }
    setAccess({ state: 'checking' })
    check().then(
      () => setAccess({ state: 'ok' }),
      (e) => {
        if (e instanceof ApiError && (e.status === 401 || e.status === 403)) setAccess({ state: 'blocked', code: e.code, message: e.detail })
        else setAccess({ state: 'ok' }) // a network or server error is the app's to show, not a sign-in problem
      },
    )
  }, [session?.uid, session?.emailVerified, needsVerify])

  if (!isAuthConfigured()) return <>{children({ session: null, signOut: null })}</>
  if (loading) return <p className="muted shell">Signing in…</p>
  if (!session) return <SignIn title={title} />
  if (needsVerify) return <VerifyEmail title={title} email={session.email} onVerified={refresh} />
  if (access.state === 'checking') return <p className="muted shell">Signing in…</p>
  if (access.state === 'blocked') return <Blocked title={title} code={access.code ?? null} message={access.message} session={session} />
  return <>{children({ session, signOut })}</>
}

type Tab = 'email' | 'phone'

export function SignIn({ title }: { title: string }) {
  const [tab, setTab] = useState<Tab>('email')
  const [error, setError] = useState<string | null>(null)
  return (
    <main className="shell signin" style={{ maxWidth: 440 }}>
      <h1>{title}</h1>
      <p className="muted">Sign in or create an account with your email or mobile number.</p>
      {/* Only when the Google provider is enabled in Firebase (VITE_AUTH_GOOGLE=1); email and phone always */}
      {GOOGLE_SIGN_IN && (
        <div className="card">
          <button className="primary" style={{ width: '100%' }} onClick={() => { setError(null); signInWithGoogle().catch((err) => setError(friendly(err))) }}>
            Continue with Google
          </button>
        </div>
      )}
      <div className="card">
        <div className="signin-tabs" role="tablist" aria-label="Sign in with">
          {(['email', 'phone'] as const).map((t) => (
            <button key={t} role="tab" id={`tab-${t}`} aria-selected={tab === t} aria-controls={`panel-${t}`} className={tab === t ? 'on' : ''} onClick={() => { setTab(t); setError(null) }}>
              {t === 'email' ? 'Email' : 'Mobile number'}
            </button>
          ))}
        </div>
        <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`}>
          {tab === 'email' ? <EmailForm onError={setError} /> : <PhoneForm onError={setError} />}
        </div>
        {error && <p className="muted alert" role="alert">{error}</p>}
      </div>
    </main>
  )
}

function EmailForm({ onError }: { onError: (e: string | null) => void }) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [mode, setMode] = useState<'in' | 'up' | 'reset'>('in')
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<string | null>(null)

  async function submit(e: FormEvent) {
    e.preventDefault()
    onError(null); setNote(null); setBusy(true)
    try {
      if (mode === 'in') await signInWithEmail(email, password)
      else if (mode === 'up') await signUpWithEmail(email, password)
      else { await sendPasswordReset(email); setNote(`If ${email.trim()} has an account, a reset link is on its way.`); setMode('in') }
    } catch (err) {
      onError(friendly(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={submit} className="signin-form">
      <label className="muted" htmlFor="signin-email">Email</label>
      <input id="signin-email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
      {mode !== 'reset' && (
        <>
          <label className="muted" htmlFor="signin-password">Password</label>
          <input id="signin-password" type="password" autoComplete={mode === 'in' ? 'current-password' : 'new-password'} required minLength={8} value={password} onChange={(e) => setPassword(e.target.value)} />
        </>
      )}
      <div className="row wrap">
        <button className="primary" type="submit" disabled={busy}>{mode === 'in' ? 'Sign in' : mode === 'up' ? 'Create account' : 'Send reset link'}</button>
        {mode === 'in' && <button type="button" className="link" onClick={() => setMode('up')}>New here? Create an account</button>}
        {mode !== 'in' && <button type="button" className="link" onClick={() => setMode('in')}>Have an account? Sign in</button>}
        {mode === 'in' && <button type="button" className="link" onClick={() => setMode('reset')}>Forgot password?</button>}
      </div>
      {mode === 'up' && <p className="muted small">We'll email you a link to confirm the address. At least 8 characters for the password.</p>}
      {note && <p className="muted small" role="status">{note}</p>}
    </form>
  )
}

function PhoneForm({ onError }: { onError: (e: string | null) => void }) {
  const [phone, setPhone] = useState('')
  const [code, setCode] = useState('')
  const [confirm, setConfirm] = useState<ConfirmationResult | null>(null)
  const [busy, setBusy] = useState(false)
  const e164 = phone.replace(/[\s\-.()]/g, '')

  async function send(e: FormEvent) {
    e.preventDefault()
    onError(null)
    if (!/^\+[1-9]\d{7,14}$/.test(e164)) return onError('Include the country code, for example +1 555 123 4567.')
    setBusy(true)
    try { setConfirm(await startPhoneSignIn(e164, 'phone-send')) } catch (err) { onError(friendly(err)) } finally { setBusy(false) }
  }
  async function verify(e: FormEvent) {
    e.preventDefault()
    if (!confirm) return
    onError(null); setBusy(true)
    try { await confirmPhoneCode(confirm, code) } catch (err) { onError(friendly(err)) } finally { setBusy(false) }
  }

  if (confirm) {
    return (
      <form onSubmit={verify} className="signin-form">
        <label className="muted" htmlFor="signin-code">The 6-digit code we texted to {e164}</label>
        <input id="signin-code" inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6} required value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} />
        <div className="row wrap">
          <button className="primary" type="submit" disabled={busy || code.length !== 6}>Verify</button>
          <button type="button" className="link" onClick={() => { setConfirm(null); setCode('') }}>Use a different number</button>
        </div>
      </form>
    )
  }
  return (
    <form onSubmit={send} className="signin-form">
      <label className="muted" htmlFor="signin-phone">Mobile number, with country code</label>
      <input id="signin-phone" type="tel" autoComplete="tel" placeholder="+1 555 123 4567" required value={phone} onChange={(e) => setPhone(e.target.value)} />
      <div className="row wrap">
        <button id="phone-send" className="primary" type="submit" disabled={busy}>Text me a code</button>
      </div>
      <p className="muted small">Signing in with a number also creates your account the first time. Message and data rates may apply.</p>
    </form>
  )
}

function VerifyEmail({ title, email, onVerified }: { title: string; email: string | null; onVerified: () => Promise<void> }) {
  const [note, setNote] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  return (
    <main className="shell" style={{ maxWidth: 440 }}>
      <h1>{title}</h1>
      <div className="card">
        <h2 style={{ marginTop: 0 }}>Check your inbox</h2>
        <p>We sent a link to <strong>{email}</strong>. Open it to confirm your address, then come back here.</p>
        <div className="row wrap">
          <button className="primary" disabled={busy} onClick={() => { setBusy(true); setNote(null); void onVerified().then(() => setNote('Not verified yet. Open the link in the email, then try again.')).finally(() => setBusy(false)) }}>I've verified</button>
          <button onClick={() => void resendVerification().then(() => setNote('Sent another link.'), (e) => setNote(friendly(e)))}>Resend the email</button>
          <button onClick={() => void signOut()}>Sign out</button>
        </div>
        {note && <p className="muted small" role="status">{note}</p>}
      </div>
    </main>
  )
}

function Blocked({ title, code, message, session }: { title: string; code: AccessCode | null; message?: string | undefined; session: Session }) {
  const who = session.email ?? session.phone ?? 'this account'
  const heading = code === 'not_invited' ? "You're not on the tester list yet"
    : code === 'registration_closed' ? 'New accounts are closed'
    : code === 'account_disabled' ? 'This account is disabled'
    : code === 'verify_email' ? 'Verify your email first'
    : 'You can’t sign in right now'
  const body = code === 'not_invited' ? `Ask the person who invited you to add ${who}, then sign in again.`
    : code === 'registration_closed' ? 'Sign-ups are paused. Try again later.'
    : code === 'account_disabled' ? 'Contact the person who runs this to turn it back on.'
    : message ?? 'Sign out and try again.'
  return (
    <main className="shell" style={{ maxWidth: 440 }}>
      <h1>{title}</h1>
      <div className="card" role="alert">
        <h2 style={{ marginTop: 0 }}>{heading}</h2>
        <p>{body}</p>
        <p className="muted small">Signed in as {who}.</p>
        <button onClick={() => void signOut()}>Sign out</button>
      </div>
    </main>
  )
}

export function friendly(err: unknown): string {
  switch (codeOf(err)) {
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
      return 'That email and password do not match.'
    case 'auth/email-already-in-use':
      return 'An account with that email already exists. Sign in instead.'
    case 'auth/weak-password':
      return 'Use a longer password (at least 8 characters).'
    case 'auth/invalid-email':
      return 'That is not an email address.'
    case 'auth/popup-closed-by-user':
      return 'Sign-in window was closed.'
    case 'auth/invalid-phone-number':
      return 'That number does not look right. Include the country code, for example +1 555 123 4567.'
    case 'auth/invalid-verification-code':
      return 'That code is not right. Check the text and try again.'
    case 'auth/code-expired':
      return 'That code has expired. Ask for a new one.'
    case 'auth/too-many-requests':
      return 'Too many attempts. Wait a few minutes and try again.'
    case 'auth/operation-not-allowed':
      return 'This way of signing in is not switched on yet.'
    case 'auth/requires-recent-login':
      return 'For your security, sign in again and retry.'
    default:
      return err instanceof Error ? err.message : 'Sign-in failed.'
  }
}

import { useEffect, useState } from 'react'
import type { MeUsage } from '@weftotum/schema'
import { ApiError } from '@weftotum/ui-core'
import { deleteSignInAccount, friendly } from '@weftotum/ui-web'
import { api } from '../api'
import { maskContact, providerLabel, useAccount } from '../components/account'

const errText = (e: unknown) => (e instanceof ApiError ? e.detail : friendly(e))

/**
 * Settings › Account: who you are (identifier masked, your user id, how you signed in), your name,
 * Sign out, and Delete account. Local mode has one built-in account and nothing to delete.
 */
export function AccountSection() {
  const { me, reload, signOut } = useAccount()
  const [name, setName] = useState(me?.displayName ?? '')
  const [note, setNote] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => { setName(me?.displayName ?? '') }, [me?.displayName])
  const local = me?.mode !== 'cloud'

  const saveName = async () => {
    const v = name.trim()
    if ((v || null) === (me?.displayName ?? null)) return
    setError(null); setNote(null)
    try { await api.me.setDisplayName(v || null); await reload(); setNote('Saved.') } catch (e) { setError(errText(e)) }
  }

  return (
    <div className="settings account-section">
      <h2 id="account-heading">Account</h2>
      {!me && <p className="muted">Loading…</p>}
      {me && (
        <div className="card">
          <dl className="about-list">
            <dt>{me.kind === 'phone' ? 'Mobile number' : 'Email'}</dt>
            <dd>{local ? 'Local mode · no sign-in' : maskContact(me.kind, me.contact) || 'Unknown'}</dd>
            <dt>Signed in with</dt><dd>{providerLabel(me.provider)}</dd>
            <dt>User id</dt><dd><code className="user-id">{me.id}</code></dd>
            <dt>AI usage today</dt><dd><AiUsageLine /></dd>
            <dt><label htmlFor="account-name">Name</label></dt>
            <dd className="row wrap">
              <input id="account-name" maxLength={80} value={name} placeholder="How you'd like to be shown" onChange={(e) => setName(e.target.value)} onBlur={() => void saveName()} onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }} />
            </dd>
          </dl>
          {note && <p className="muted small" role="status">{note}</p>}
          {error && <p className="alert small" role="alert">{error}</p>}
          {!local && signOut && <div className="row"><button onClick={() => void signOut()}>Sign out</button></div>}
          {local && <p className="muted small">Local mode keeps one built-in account on this computer. There is nothing to sign out of or delete.</p>}
        </div>
      )}
      {me && !local && <DeleteAccount />}
    </div>
  )
}

const usd = (n: number) => (n > 0 && n < 0.01 ? '<$0.01' : `$${n.toFixed(2)}`)

/** "AI usage today: $0.12 of $1.00 (resets at midnight UTC)" */
export function AiUsageLine() {
  const [u, setU] = useState<MeUsage | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => { api.me.usage().then(setU, () => setFailed(true)) }, [])
  if (failed) return <span className="muted">Unavailable</span>
  if (!u) return <span className="muted">…</span>
  const text = u.limitUsd === null ? `${usd(u.todayUsd)} (no limit)`
    : u.limitUsd === 0 ? 'AI features are turned off for your account'
    : `${usd(u.todayUsd)} of ${usd(u.limitUsd)} (resets at midnight UTC)`
  const over = u.limitUsd !== null && u.limitUsd > 0 && u.todayUsd >= u.limitUsd
  return <span className={over ? 'alert' : undefined} data-testid="ai-usage">{text}{over ? '. Today\'s allowance is used up.' : ''}</span>
}

function DeleteAccount() {
  const { signOut } = useAccount()
  const [open, setOpen] = useState(false)
  const [typed, setTyped] = useState('')
  const [password, setPassword] = useState('')
  const [stage, setStage] = useState<'confirm' | 'needs-password' | 'sign-in-again' | 'busy'>('confirm')
  const [error, setError] = useState<string | null>(null)

  const run = async () => {
    setError(null)
    setStage('busy')
    try {
      // The data first: once the server copy is gone, the sign-in account is just a name
      if (stage !== 'needs-password') await api.me.remove()
      const r = await deleteSignInAccount(password || undefined)
      if (r === 'deleted') { await signOut?.().catch(() => {}); return }
      setStage(r)
    } catch (e) {
      setError(errText(e))
      setStage('confirm')
    }
  }

  return (
    <div className="card danger-zone" role="group" aria-labelledby="delete-account-heading">
      <h3 id="delete-account-heading">Delete account</h3>
      <p className="small">Removes everything: your tasks, projects and tags, the copies of mail and chat the app keeps, your connections and their credentials, your preferences and your activity log. This cannot be undone.</p>
      {!open && <button className="danger-outline" onClick={() => setOpen(true)}>Delete account…</button>}
      {open && stage !== 'needs-password' && stage !== 'sign-in-again' && (
        <div className="row wrap">
          <label className="small" htmlFor="delete-confirm">Type <strong>delete</strong> to confirm</label>
          <input id="delete-confirm" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" />
          <button onClick={() => { setOpen(false); setTyped('') }}>Cancel</button>
          <button className="danger-outline" disabled={typed.trim().toLowerCase() !== 'delete' || stage === 'busy'} onClick={() => void run()}>
            {stage === 'busy' ? 'Deleting…' : 'Delete my account'}
          </button>
        </div>
      )}
      {stage === 'needs-password' && (
        <div className="row wrap">
          <p className="small">Your data is deleted. To remove the sign-in itself, enter your password once more.</p>
          <input type="password" aria-label="Password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          <button className="danger-outline" disabled={!password} onClick={() => void run()}>Finish deleting</button>
        </div>
      )}
      {stage === 'sign-in-again' && (
        <div>
          <p className="small">Your data is deleted. To remove the sign-in itself, sign out, sign in again, and choose Delete account once more.</p>
          <button onClick={() => void signOut?.()}>Sign out</button>
        </div>
      )}
      {error && <p className="alert small" role="alert">{error}</p>}
    </div>
  )
}

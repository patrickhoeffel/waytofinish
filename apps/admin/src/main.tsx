import { StrictMode, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, NavLink, Route, Routes } from 'react-router'
import type { AdminUserView, AuditEventView, ConnectorHealth, InviteView } from '@weftotum/schema'
import { AuthGate, ThemePicker } from '@weftotum/ui-web'
import { APP_NAME, ApiError } from '@weftotum/ui-core'
import '@weftotum/ui-web/styles.css'
import { api } from './api'
import { Usage } from './Usage'

/**
 * Admin console. Light on purpose: accounts, activity, connector fleet. Tests and deployments are
 * linked out to CI and the hosting dashboard rather than rebuilt here.
 */
document.title = `${APP_NAME} Admin`

function App() {
  return (
    <AuthGate title={`${APP_NAME} Admin`} check={() => api.admin.users()}>
      {({ signOut }) => (
        <div className="shell">
          <nav>
            <h1 className="brand"><img className="brand-logo" src={`${import.meta.env.BASE_URL}logo.png`} alt="" width={30} height={26} /><span className="brand-name">{APP_NAME} Admin</span></h1>
            <NavLink to="/">Users</NavLink>
            <NavLink to="/testers">Testers</NavLink>
            <NavLink to="/activity">Activity</NavLink>
            <NavLink to="/connectors">Connectors</NavLink>
            <NavLink to="/usage">Usage</NavLink>
            <a href={import.meta.env.VITE_CI_URL ?? '#'} target="_blank" rel="noreferrer">CI</a>
            <a href={import.meta.env.VITE_DEPLOY_URL ?? '#'} target="_blank" rel="noreferrer">Deploys</a>
            <ThemePicker />
            {signOut && <button onClick={() => void signOut()}>Sign out</button>}
          </nav>
          <Routes>
            <Route path="/" element={<Users />} />
            <Route path="/testers" element={<Testers />} />
            <Route path="/activity" element={<Activity />} />
            <Route path="/connectors" element={<Connectors />} />
            <Route path="/usage" element={<Usage />} />
          </Routes>
        </div>
      )}
    </AuthGate>
  )
}

function useLoad<T>(fn: () => Promise<T>) {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState<string | null>(null)
  const reload = () => fn().then(setData).catch((e) => setError(String(e)))
  useEffect(() => { void reload() }, [])
  return { data, error, reload }
}

function Users() {
  const { data, error, reload } = useLoad(() => api.admin.users())
  return (
    <section aria-labelledby="users-heading">
      <h2 id="users-heading">Users</h2>
      {error && <p className="muted" role="alert">{error}</p>}
      <ul>
        {data?.map((u: AdminUserView) => (
          <li key={u.id} className="card row">
            <div style={{ flex: 1 }}>
              <div>{u.displayName ? <strong>{u.displayName} </strong> : null}{u.contactMasked ?? 'no contact'} {u.kind === 'phone' ? <span className="pill">mobile</span> : null} {u.role === 'superuser' && <span className="pill">superuser</span>} {u.disabledAt && <span className="pill err">disabled</span>}</div>
              <div className="muted">{u.connectedServers} connected · joined {new Date(u.createdAt).toLocaleDateString()}</div>
            </div>
            <button onClick={() => api.admin.updateUser(u.id, { disabled: !u.disabledAt }).then(reload)}>{u.disabledAt ? 'Enable' : 'Disable'}</button>
            <button onClick={() => api.admin.updateUser(u.id, { role: u.role === 'superuser' ? 'user' : 'superuser' }).then(reload)}>
              {u.role === 'superuser' ? 'Demote' : 'Promote'}
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}

const message = (e: unknown) => (e instanceof ApiError ? e.detail : e instanceof Error ? e.message : String(e))

/**
 * Testers: who may register while REGISTRATION=invite. Add someone's email or mobile number with a
 * label; only a keyed hash of the identifier is stored, so this list shows your labels, not addresses.
 */
function Testers() {
  const { data, error, reload } = useLoad(() => api.admin.invites())
  const [identifier, setIdentifier] = useState('')
  const [label, setLabel] = useState('')
  const [note, setNote] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const invite = async () => {
    setBusy(true); setNote(null)
    try { const i = await api.admin.invite(identifier, label); setNote(`Invited ${i.label}. They can now create an account with that ${i.kind === 'phone' ? 'number' : 'email'}.`); setIdentifier(''); setLabel(''); await reload() }
    catch (e) { setNote(message(e)) }
    finally { setBusy(false) }
  }
  return (
    <section aria-labelledby="testers-heading">
      <h2 id="testers-heading">Testers</h2>
      <p className="muted">Invite someone by email or mobile number (with country code, e.g. +1 555 123 4567). Only a keyed hash is kept, so this list shows the label you give, not the address.</p>
      <form className="card row wrap" onSubmit={(e) => { e.preventDefault(); void invite() }}>
        <input aria-label="Email or mobile number" placeholder="Email or +1 555 123 4567" value={identifier} onChange={(e) => setIdentifier(e.target.value)} style={{ flex: 2, minWidth: 200 }} />
        <input aria-label="Label" placeholder="Label, e.g. Sam" maxLength={60} value={label} onChange={(e) => setLabel(e.target.value)} style={{ flex: 1, minWidth: 120 }} />
        <button className="primary" type="submit" disabled={busy || !identifier.trim() || !label.trim()}>Invite</button>
      </form>
      {note && <p className="muted" role="status">{note}</p>}
      {error && <p className="muted" role="alert">{error}</p>}
      <ul>
        {data?.map((i: InviteView) => (
          <li key={i.id} className="card row">
            <div style={{ flex: 1 }}>
              <strong>{i.label}</strong> <span className="pill">{i.kind === 'phone' ? 'mobile' : 'email'}</span> {i.usedAt ? <span className="pill ok">joined {new Date(i.usedAt).toLocaleDateString()}</span> : <span className="pill">not joined yet</span>}
              <div className="muted">invited {new Date(i.createdAt).toLocaleDateString()}</div>
            </div>
            <button className="danger-outline" onClick={() => void api.admin.revokeInvite(i.id).then(reload, (e) => setNote(message(e)))}>Revoke</button>
          </li>
        ))}
        {data?.length === 0 && <li className="muted">No invitations yet.</li>}
      </ul>
    </section>
  )
}

function Activity() {
  const { data, error } = useLoad(() => api.admin.activity())
  return (
    <section aria-labelledby="activity-heading">
      <h2 id="activity-heading">Activity</h2>
      {error && <p className="muted" role="alert">{error}</p>}
      <ul>
        {data?.map((e: AuditEventView) => (
          <li key={e.id} className="card row">
            <code style={{ flex: 1 }}>{e.event}</code>
            <span className="muted">{e.actor}</span>
            <span className="muted">{new Date(e.at).toLocaleString()}</span>
          </li>
        ))}
      </ul>
    </section>
  )
}

function Connectors() {
  const { data, error } = useLoad(() => api.admin.connectors())
  return (
    <section aria-labelledby="connectors-heading">
      <h2 id="connectors-heading">Connector fleet</h2>
      {error && <p className="muted" role="alert">{error}</p>}
      <ul>
        {data?.map((c: ConnectorHealth) => (
          <li key={c.catalogSlug} className="card row">
            <strong style={{ flex: 1 }}>{c.catalogSlug}</strong>
            <span className="pill ok">{c.connected} connected</span>
            <span className={`pill ${c.errored ? 'err' : ''}`}>{c.errored} errored</span>
            <span className="muted">of {c.total}</span>
          </li>
        ))}
      </ul>
    </section>
  )
}

createRoot(document.getElementById('root')!).render(
  <StrictMode><BrowserRouter basename={import.meta.env.BASE_URL.replace(/\/$/, '')}><App /></BrowserRouter></StrictMode>,
)

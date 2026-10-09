import { StrictMode, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, NavLink, Route, Routes } from 'react-router'
import type { AdminUserView, AuditEventView, ConnectorHealth } from '@weftotum/schema'
import { AuthGate, ThemePicker } from '@weftotum/ui-web'
import '@weftotum/ui-web/styles.css'
import { api } from './api'

/**
 * Admin console. Light on purpose: accounts, activity, connector fleet. Tests and deployments are
 * linked out to CI and the hosting dashboard rather than rebuilt here.
 */
function App() {
  return (
    <AuthGate title="Weftotum Admin">
      {({ signOut }) => (
        <div className="shell">
          <nav>
            <h1>Weftotum Admin</h1>
            <NavLink to="/">Users</NavLink>
            <NavLink to="/activity">Activity</NavLink>
            <NavLink to="/connectors">Connectors</NavLink>
            <a href={import.meta.env.VITE_CI_URL ?? '#'} target="_blank" rel="noreferrer">CI</a>
            <a href={import.meta.env.VITE_DEPLOY_URL ?? '#'} target="_blank" rel="noreferrer">Deploys</a>
            <ThemePicker />
            {signOut && <button onClick={() => void signOut()}>Sign out</button>}
          </nav>
          <Routes>
            <Route path="/" element={<Users />} />
            <Route path="/activity" element={<Activity />} />
            <Route path="/connectors" element={<Connectors />} />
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
              <div>{u.email} {u.role === 'superuser' && <span className="pill">superuser</span>} {u.disabledAt && <span className="pill err">disabled</span>}</div>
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

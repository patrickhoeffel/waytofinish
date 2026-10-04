import { useEffect, useState } from 'react'
import type { CatalogEntry, McpServerView, ToolPolicy } from '@weftotum/schema'
import { api } from '../api'

/**
 * Setup: pick a connector from the catalog (or paste any MCP server URL), authorize it with OAuth or
 * an API key, test it, then decide per tool whether agents may use it on their own, must ask, or
 * may not use it at all.
 */
export function SetupPage() {
  const [catalog, setCatalog] = useState<CatalogEntry[]>([])
  const [servers, setServers] = useState<McpServerView[]>([])
  const [slug, setSlug] = useState('custom')
  const [endpoint, setEndpoint] = useState('')
  const [label, setLabel] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [notice, setNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)
  const [busy, setBusy] = useState(false)

  const refresh = () => api.setup.servers().then(setServers).catch((e) => setNotice({ kind: 'err', text: String(e) }))
  useEffect(() => {
    api.setup.catalog().then(setCatalog).catch((e) => setNotice({ kind: 'err', text: String(e) }))
    void refresh()
    // Returning from an authorization server
    const q = new URLSearchParams(window.location.search)
    if (q.get('connected')) setNotice({ kind: 'ok', text: 'Connection authorized.' })
    if (q.get('oauth_error')) setNotice({ kind: 'err', text: `Authorization failed: ${q.get('oauth_error')}` })
    if (q.has('connected') || q.has('oauth_error')) window.history.replaceState(null, '', window.location.pathname)
  }, [])

  const entry = catalog.find((c) => c.slug === slug)

  async function startAuth(id: string) {
    setBusy(true)
    try {
      const r = await api.setup.authorize(id, `${window.location.origin}/setup`)
      if (r.authorizationUrl) {
        window.location.assign(r.authorizationUrl)
        return
      }
      setNotice({ kind: 'ok', text: 'Already authorized.' })
      await refresh()
    } catch (e) {
      setNotice({ kind: 'err', text: String(e) })
      await refresh()
    } finally {
      setBusy(false)
    }
  }

  async function add() {
    if (!entry) return
    setBusy(true)
    try {
      const server = await api.setup.addServer({
        label: label || entry.name,
        catalogSlug: entry.slug,
        transport: entry.transport,
        endpoint: endpoint || entry.endpoint,
      })
      setLabel(''); setEndpoint('')
      if (entry.auth === 'api_key' && apiKey) {
        await api.setup.setCredential(server.id, { kind: 'api_key', value: apiKey })
        setApiKey('')
        await api.setup.testServer(server.id)
        await refresh()
      } else if (entry.auth === 'oauth') {
        await startAuth(server.id)
      } else {
        await api.setup.testServer(server.id)
        await refresh()
      }
    } catch (e) {
      setNotice({ kind: 'err', text: String(e) })
    } finally {
      setBusy(false)
    }
  }

  return (
    <section aria-labelledby="setup-heading">
      <h2 id="setup-heading">Connections</h2>
      <p className="muted">Every connection is an MCP server. Credentials are stored encrypted and never leave your account.</p>
      <div className="card">
        <div className="row" style={{ flexWrap: 'wrap' }}>
          <select aria-label="Connector" value={slug} onChange={(e) => setSlug(e.target.value)}>
            {catalog.map((c) => <option key={c.slug} value={c.slug}>{c.name}</option>)}
          </select>
          <input aria-label="Label" placeholder="Label (e.g. Work Gmail)" value={label} onChange={(e) => setLabel(e.target.value)} />
          <input aria-label="Server URL" placeholder="MCP server URL" value={endpoint} onChange={(e) => setEndpoint(e.target.value)} style={{ flex: 1, minWidth: 220 }} />
          {entry?.auth === 'api_key' && (
            <input aria-label="API key" type="password" placeholder="API key" value={apiKey} onChange={(e) => setApiKey(e.target.value)} />
          )}
          <button className="primary" onClick={add} disabled={busy || !entry || (!endpoint && !entry.endpoint)}>
            {entry?.auth === 'oauth' ? 'Connect & authorize' : 'Connect'}
          </button>
        </div>
        {entry && (
          <p className="muted">
            {entry.description}{' '}
            {entry.auth === 'oauth' ? 'You will be sent to the provider to sign in.' : entry.auth === 'api_key' ? 'Needs an API key.' : ''}
          </p>
        )}
      </div>
      {notice && (
        <p className="muted" role={notice.kind === 'err' ? 'alert' : 'status'} style={notice.kind === 'err' ? { color: 'var(--danger)' } : { color: 'var(--ok)' }}>
          {notice.text}
        </p>
      )}
      <ul>{servers.map((s) => <Server key={s.id} s={s} busy={busy} onChange={refresh} onAuthorize={() => startAuth(s.id)} />)}</ul>
      {servers.length === 0 && <p className="muted">No connections yet.</p>}
    </section>
  )
}

function Server({ s, busy, onChange, onAuthorize }: { s: McpServerView; busy: boolean; onChange: () => void; onAuthorize: () => void }) {
  const test = () => api.setup.testServer(s.id).then(onChange, onChange)
  const remove = () => api.setup.removeServer(s.id).then(onChange)
  const setPolicy = (toolName: string, policy: ToolPolicy) => api.setup.setPolicy(s.id, { toolName, policy }).then(onChange)
  return (
    <li className="card">
      <div className="row">
        <strong style={{ flex: 1 }}>{s.label}</strong>
        <span className={`pill ${s.status === 'connected' ? 'ok' : s.status === 'error' ? 'err' : ''}`}>{s.status.replace('_', ' ')}</span>
        {s.status !== 'connected' && <button onClick={onAuthorize} disabled={busy}>Authorize</button>}
        <button onClick={test} disabled={busy}>Test</button>
        <button onClick={remove} disabled={busy}>Remove</button>
      </div>
      <div className="muted">{s.endpoint}</div>
      {s.lastError && <div className="muted" style={{ color: 'var(--danger)' }}>{s.lastError}</div>}
      {s.advertisedTools.length > 0 && (
        <ul style={{ marginTop: 8 }}>
          {s.advertisedTools.map((t) => (
            <li key={t.name} className="row" style={{ padding: '4px 0' }}>
              <code style={{ flex: 1 }}>{t.name}</code>
              <select aria-label={`Policy for ${t.name}`} defaultValue="ask" onChange={(e) => setPolicy(t.name, e.target.value as ToolPolicy)}>
                <option value="ask">Ask me first</option>
                <option value="autonomous">Allow on its own</option>
                <option value="disabled">Never</option>
              </select>
            </li>
          ))}
        </ul>
      )}
    </li>
  )
}

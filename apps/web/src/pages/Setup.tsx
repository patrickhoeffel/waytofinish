import { useEffect, useState } from 'react'
import type { CatalogEntry, McpServerView, ToolPolicy } from '@weftotum/schema'
import { api } from '../api'

/**
 * Setup: pick a connector from the catalog (or paste any MCP server URL), connect it, test it,
 * then decide per tool whether agents may use it on their own, must ask, or may not use it at all.
 */
export function SetupPage() {
  const [catalog, setCatalog] = useState<CatalogEntry[]>([])
  const [servers, setServers] = useState<McpServerView[]>([])
  const [slug, setSlug] = useState('custom')
  const [endpoint, setEndpoint] = useState('')
  const [label, setLabel] = useState('')
  const [error, setError] = useState<string | null>(null)

  const refresh = () => api.setup.servers().then(setServers).catch((e) => setError(String(e)))
  useEffect(() => {
    api.setup.catalog().then(setCatalog).catch((e) => setError(String(e)))
    void refresh()
  }, [])

  const entry = catalog.find((c) => c.slug === slug)

  async function add() {
    if (!entry) return
    await api.setup.addServer({
      label: label || entry.name,
      catalogSlug: entry.slug,
      transport: entry.transport,
      endpoint: endpoint || entry.endpoint,
    })
    setLabel(''); setEndpoint('')
    await refresh()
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
          <button className="primary" onClick={add} disabled={!entry || (!endpoint && !entry.endpoint)}>Connect</button>
        </div>
        {entry && <p className="muted">{entry.description} {entry.auth === 'oauth' ? 'Signs in with OAuth.' : entry.auth === 'api_key' ? 'Needs an API key.' : ''}</p>}
      </div>
      {error && <p className="muted" role="alert">{error}</p>}
      <ul>{servers.map((s) => <Server key={s.id} s={s} onChange={refresh} />)}</ul>
      {servers.length === 0 && <p className="muted">No connections yet.</p>}
    </section>
  )
}

function Server({ s, onChange }: { s: McpServerView; onChange: () => void }) {
  const test = () => api.setup.testServer(s.id).then(onChange, onChange)
  const remove = () => api.setup.removeServer(s.id).then(onChange)
  const setPolicy = (toolName: string, policy: ToolPolicy) => api.setup.setPolicy(s.id, { toolName, policy }).then(onChange)
  return (
    <li className="card">
      <div className="row">
        <strong style={{ flex: 1 }}>{s.label}</strong>
        <span className={`pill ${s.status === 'connected' ? 'ok' : s.status === 'error' ? 'err' : ''}`}>{s.status.replace('_', ' ')}</span>
        <button onClick={test}>Test</button>
        <button onClick={remove}>Remove</button>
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

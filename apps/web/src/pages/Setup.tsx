import { useEffect, useState } from 'react'
import type { CatalogEntry, McpServerView, ToolPolicy } from '@weftotum/schema'
import { ApiError } from '@weftotum/ui-core'
import { api } from '../api'
import { ConnectorIcon } from '../components/ConnectorIcon'
import { fmtWhen } from '../components/time'

type Notice = { kind: 'ok' | 'err'; text: string } | null

/** API errors arrive as JSON bodies; show the message, not the envelope. */
function message(e: unknown): string {
  if (e instanceof ApiError) {
    const body = e.message.replace(/^API \d+: /, '')
    try { return (JSON.parse(body) as { error?: string }).error ?? body } catch { return body }
  }
  return e instanceof Error ? e.message : String(e)
}

/**
 * Setup: connect sources. Google products sign in with Google, once per account. Other connectors
 * take an MCP server URL and sign in with OAuth or an API key. Each connection then lists its tools
 * so you decide per tool whether agents may use it on their own, must ask, or may not use it at all.
 */
export function SetupPage() {
  const [catalog, setCatalog] = useState<CatalogEntry[]>([])
  const [servers, setServers] = useState<McpServerView[]>([])
  const [googleReady, setGoogleReady] = useState<boolean | null>(null)
  const [slug, setSlug] = useState('custom')
  const [endpoint, setEndpoint] = useState('')
  const [label, setLabel] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [notice, setNotice] = useState<Notice>(null)
  // Per connection: syncing one account must not lock the others. 'google' / 'add' guard the forms.
  const [busy, setBusy] = useState<Set<string>>(new Set())
  const [results, setResults] = useState<Record<string, Notice>>({})
  const [scan, setScan] = useState<Notice>(null)
  const isBusy = (key: string) => busy.has(key)
  const mark = (key: string, on: boolean) => setBusy((b) => { const n = new Set(b); if (on) n.add(key); else n.delete(key); return n })

  const refresh = () => api.setup.servers().then(setServers).catch((e) => setNotice({ kind: 'err', text: message(e) }))
  useEffect(() => {
    api.setup.catalog().then(setCatalog).catch((e) => setNotice({ kind: 'err', text: message(e) }))
    api.setup.capabilities().then((c) => setGoogleReady(c.google)).catch(() => setGoogleReady(false))
    void refresh()
    const q = new URLSearchParams(window.location.search)
    if (q.get('connected')) setNotice({ kind: 'ok', text: 'Connected.' })
    if (q.get('oauth_error')) setNotice({ kind: 'err', text: q.get('oauth_error')! })
    if (q.has('connected') || q.has('oauth_error')) window.history.replaceState(null, '', window.location.pathname + window.location.hash)
  }, [])

  const isGoogle = (c: CatalogEntry) => c.auth === 'google' || c.slug === 'gmail' || c.slug.startsWith('google-')
  const google = catalog.filter(isGoogle)
  const others = catalog.filter((c) => !isGoogle(c))
  const entry = others.find((c) => c.slug === slug)
  const returnTo = `${window.location.origin}/settings#setup`

  async function run(key: string, f: () => Promise<void>) {
    if (isBusy(key)) return
    mark(key, true)
    setNotice(null)
    try { await f() } catch (e) { setNotice({ kind: 'err', text: message(e) }) } finally { mark(key, false) }
  }

  const signInWithGoogle = (input: { catalogSlug?: string; serverId?: string }) =>
    run(input.serverId ?? input.catalogSlug ?? 'google', async () => {
      const { authorizationUrl } = await api.setup.googleStart({ ...input, returnTo })
      window.location.assign(authorizationUrl)
    })

  const startOAuth = (id: string) =>
    run(id, async () => {
      const r = await api.setup.authorize(id, returnTo)
      if (r.authorizationUrl) return window.location.assign(r.authorizationUrl)
      setNotice({ kind: 'ok', text: 'Already authorized.' })
      await refresh()
    })

  const add = () =>
    run('add', async () => {
      if (!entry) return
      const server = await api.setup.addServer({ label: label || entry.name, catalogSlug: entry.slug, transport: entry.transport, endpoint: endpoint || entry.endpoint })
      setLabel(''); setEndpoint('')
      if (entry.auth === 'api_key' && apiKey) {
        await api.setup.setCredential(server.id, { kind: 'api_key', value: apiKey })
        setApiKey('')
      }
      if (entry.auth === 'oauth') return startOAuth(server.id)
      await api.setup.testServer(server.id)
      await refresh()
    })

  // Each sync reports on its own card, so syncs running side by side do not overwrite each other
  const sync = async (s: McpServerView) => {
    if (isBusy(s.id)) return
    mark(s.id, true)
    setResults((r) => { const n = { ...r }; delete n[s.id]; return n })
    try {
      const r = await api.setup.sync(s.id)
      const parts = [`${r.fetched} new`, `${r.proposed} proposed`]
      if (r.duplicates) parts.push(`${r.duplicates} already seen`)
      if (r.skipped) parts.push(`${r.skipped} skipped`)
      if (r.via === 'gmail-api') parts.push('read through the Gmail API until the Gmail MCP server is available')
      if (r.via === 'chat-api') parts.push('read through the Chat API until the Chat MCP server is available')
      setResults((x) => ({ ...x, [s.id]: r.errors.length ? { kind: 'err', text: `${parts.join(', ')}. ${r.errors.length} failed: ${r.errors[0]}` } : { kind: 'ok', text: `${parts.join(', ')}.` } }))
      await refresh()
    } catch (e) {
      setResults((x) => ({ ...x, [s.id]: { kind: 'err', text: message(e) } }))
    } finally {
      mark(s.id, false)
    }
  }

  return (
    <div className="setup-section">
      <h2 id="setup-heading">Setup <span className="muted small">Connections</span></h2>
      <p className="muted">Every connection is an MCP server. Credentials are stored encrypted and never leave your account.</p>

      <div className="card">
        <h3 style={{ marginTop: 0 }}>Google</h3>
        {googleReady === false && (
          <p className="muted alert" role="alert">Google sign-in is not configured on this server. See docs/GOOGLE_SETUP.md.</p>
        )}
        <ul>
          {google.map((g) => (
            <li key={g.slug} className="row" style={{ padding: '6px 0', flexWrap: 'wrap' }}>
              <ConnectorIcon slug={g.slug} />
              <div style={{ flex: 1, minWidth: 220 }}>
                <strong>{g.name}</strong>
                <div className="muted">{g.available ? g.description : g.note}</div>
              </div>
              {g.available ? (
                <button className="primary" disabled={!googleReady || isBusy(g.slug)} onClick={() => signInWithGoogle({ catalogSlug: g.slug })}>
                  {servers.some((s) => s.catalogSlug === g.slug) && g.multiAccount ? 'Add another account' : 'Sign in with Google'}
                </button>
              ) : (
                <span className="pill">Not available yet</span>
              )}
            </li>
          ))}
        </ul>
      </div>

      {servers.some((s) => s.catalogSlug === 'gmail') && (
        <div className="card">
          <h3 style={{ marginTop: 0 }}>Attachments and links</h3>
          <p className="muted">New mail is checked for attachments and links as it syncs. Mail from before that can be checked once here.</p>
          <div className="row wrap">
            <button disabled={isBusy('inventory')} onClick={() => {
              setScan(null)
              void run('inventory', async () => {
                try {
                  const r = await api.workspace.backfillInventory()
                  const found = `Checked ${r.messages} message${r.messages === 1 ? '' : 's'} and found ${r.documents} attachment${r.documents === 1 ? '' : 's'} or link${r.documents === 1 ? '' : 's'}.`
                  setScan(r.errors.length ? { kind: 'err', text: `${found} ${r.errors.length} could not be read: ${r.errors.slice(0, 3).join('; ')}` } : { kind: 'ok', text: found })
                } catch (e) { setScan({ kind: 'err', text: message(e) }) }
              })
            }}>{isBusy('inventory') ? 'Scanning…' : 'Scan recent mail for attachments and links'}</button>
          </div>
          {scan && <p role={scan.kind === 'err' ? 'alert' : 'status'} className={scan.kind === 'err' ? 'muted alert' : 'muted notice'}>{scan.text}</p>}
        </div>
      )}

      <div className="card">
        <h3 style={{ marginTop: 0 }}>Other connectors</h3>
        <div className="row" style={{ flexWrap: 'wrap' }}>
          <select aria-label="Connector" value={slug} onChange={(e) => setSlug(e.target.value)}>
            {others.map((c) => <option key={c.slug} value={c.slug} disabled={!c.available}>{c.name}{c.available ? '' : ' (not available yet)'}</option>)}
          </select>
          <input aria-label="Label" placeholder="Label" value={label} onChange={(e) => setLabel(e.target.value)} />
          <input aria-label="Server URL" placeholder="MCP server URL" value={endpoint} onChange={(e) => setEndpoint(e.target.value)} style={{ flex: 1, minWidth: 220 }} />
          {entry?.auth === 'api_key' && <input aria-label="API key" type="password" placeholder="API key" value={apiKey} onChange={(e) => setApiKey(e.target.value)} />}
          <button className="primary" onClick={add} disabled={isBusy('add') || !entry?.available || (!endpoint && !entry.endpoint)}>
            {entry?.auth === 'oauth' ? 'Connect & authorize' : 'Connect'}
          </button>
        </div>
        {entry && <p className="muted">{entry.description}</p>}
      </div>

      {notice && <p role={notice.kind === 'err' ? 'alert' : 'status'} className={notice.kind === 'err' ? 'muted alert' : 'muted notice'}>{notice.text}</p>}

      <ul>
        {servers.map((s) => (
          <Server
            key={s.id}
            s={s}
            entry={catalog.find((c) => c.slug === s.catalogSlug)}
            busy={isBusy(s.id)}
            disabled={isBusy(s.id)}
            result={results[s.id] ?? null}
            onChange={refresh}
            onAuthorize={() => (catalog.find((c) => c.slug === s.catalogSlug)?.auth === 'google' ? signInWithGoogle({ serverId: s.id }) : startOAuth(s.id))}
            onSync={() => sync(s)}
          />
        ))}
      </ul>
      {servers.length === 0 && <p className="muted">No connections yet.</p>}
    </div>
  )
}

function Server(p: { s: McpServerView; entry: CatalogEntry | undefined; busy: boolean; disabled: boolean; result: Notice; onChange: () => void; onAuthorize: () => void; onSync: () => void }) {
  const { s } = p
  const test = () => api.setup.testServer(s.id).then(p.onChange, p.onChange)
  const remove = () => api.setup.removeServer(s.id).then(p.onChange)
  const setPolicy = (toolName: string, policy: ToolPolicy) => api.setup.setPolicy(s.id, { toolName, policy }).then(p.onChange)
  const canSync = s.status === 'connected' && (p.entry?.pollMinutes ?? 0) > 0
  const signsIn = p.entry?.auth === 'google' || p.entry?.auth === 'oauth'
  return (
    <li className="card">
      <div className="row" style={{ flexWrap: 'wrap' }}>
        <ConnectorIcon slug={s.catalogSlug} />
        <div style={{ flex: 1, minWidth: 200, overflowWrap: 'anywhere' }}>
          <strong>{s.label}</strong>
          <div className="muted">
            {p.entry?.name ?? 'Custom'} · {s.lastSyncedAt ? `synced ${fmtWhen(s.lastSyncedAt)}` : 'never synced'}
          </div>
        </div>
        <span className={`pill ${s.status === 'connected' ? 'ok' : s.status === 'error' ? 'err' : ''}`}>{s.status.replace('_', ' ')}</span>
        {canSync && <button className="primary" onClick={p.onSync} disabled={p.disabled}>{p.busy ? 'Syncing…' : 'Sync now'}</button>}
        {/* Always offered for sign-in connections, so a sign-in that went wrong can be redone */}
        {(s.status !== 'connected' || signsIn) && <button onClick={p.onAuthorize} disabled={p.disabled}>{p.entry?.auth === 'google' ? 'Sign in again' : s.status === 'connected' ? 'Authorize again' : 'Authorize'}</button>}
        <button onClick={test} disabled={p.disabled}>Test</button>
        <button onClick={remove} disabled={p.disabled}>Remove</button>
      </div>
      {p.result && <div className={`small ${p.result.kind === 'err' ? 'alert' : 'notice'}`} role={p.result.kind === 'err' ? 'alert' : 'status'}>{p.result.text}</div>}
      {s.lastError && <div className="muted alert">{s.lastError}</div>}
      {s.advertisedTools.length > 0 && (
        <details style={{ marginTop: 8 }}>
          <summary className="muted">{s.advertisedTools.length} tools · what agents may do</summary>
          <ul style={{ marginTop: 8 }}>
            {s.advertisedTools.map((t) => (
              <li key={t.name} className="row" style={{ padding: '4px 0' }}>
                <code style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }} title={t.description}>{t.name}</code>
                <select aria-label={`Policy for ${t.name}`} defaultValue="ask" onChange={(e) => setPolicy(t.name, e.target.value as ToolPolicy)}>
                  <option value="ask">Ask me first</option>
                  <option value="autonomous">Allow on its own</option>
                  <option value="disabled">Never</option>
                </select>
              </li>
            ))}
          </ul>
        </details>
      )}
    </li>
  )
}

import { useState } from 'react'
import type { CommitmentView, DocumentView, MeetingView } from '@weftotum/schema'
import { api } from '../api'
import { Icon } from './Icon'
import { fmtWhen } from './time'

/** A generic type icon for a document (never a vendor logo). */
export function docIcon(d: Pick<DocumentView, 'provider' | 'mimeType' | 'kind'>): string {
  switch (d.provider) {
    case 'google-sheet': return 'sheet'
    case 'google-slides': return 'slides'
    case 'google-doc': return 'doc'
    case 'google-drive': case 'dropbox': case 'onedrive': case 'sharepoint': case 'box': return 'folder'
    case 'docusign': return 'signature'
    case 'zoom': case 'meet': case 'teams': case 'webex': return 'video'
    case 'web': return 'link'
    default: break
  }
  const m = d.mimeType ?? ''
  if (m === 'application/pdf') return 'pdf'
  if (/spreadsheet|excel|csv/.test(m)) return 'sheet'
  if (/presentation|powerpoint/.test(m)) return 'slides'
  if (/word|document|text\//.test(m)) return 'doc'
  return d.kind === 'link' ? 'link' : 'file'
}

export const fmtSize = (n: number | null | undefined) => {
  if (n === null || n === undefined) return ''
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`
  return `${(n / (1024 * 1024)).toFixed(1)} MB`
}

const PROVIDER_NAMES: Record<string, string> = { zoom: 'Zoom', meet: 'Google Meet', teams: 'Microsoft Teams', webex: 'Webex' }
export const joinLabel = (m: Pick<MeetingView, 'joinProvider' | 'meetUrl'>) => {
  if (m.joinProvider) return `Join on ${PROVIDER_NAMES[m.joinProvider] ?? m.joinProvider}`
  const u = m.meetUrl ?? ''
  if (/zoom\.us\//.test(u)) return 'Join on Zoom'
  if (/meet\.google\.com\//.test(u)) return 'Join on Google Meet'
  if (/teams\.(microsoft|live)\.com\//.test(u)) return 'Join on Microsoft Teams'
  if (/webex\.com\//.test(u)) return 'Join on Webex'
  return 'Join'
}

/**
 * Opens a document. Files are fetched through the API with your credentials and shown in a new tab;
 * links open in a new tab. Either way it is recorded as opened, which ticks its checklist item.
 * Never called without a click; actionable links are confirmed first by the caller.
 */
/**
 * Types that are safe to show in a browser tab: they cannot run script. A blob URL has this app's
 * origin, so anything that could (HTML, SVG, XML, scripts, Office files rendered by plugins) is
 * downloaded instead of opened. Text is forced to text/plain so the browser never sniffs it as HTML.
 */
const INLINE_SAFE = /^(application\/pdf|image\/(png|jpe?g|gif|webp|bmp|avif)|text\/(plain|csv))$/i

export async function openDocument(d: Pick<DocumentView, 'id' | 'kind' | 'url' | 'name'> & { mimeType?: string | null }): Promise<void> {
  if (d.kind === 'file') {
    const inline = INLINE_SAFE.test(d.mimeType ?? '')
    // Open the tab synchronously so the browser treats it as a user action, then fill it
    const tab = inline ? window.open('', '_blank') : null
    if (tab) tab.opener = null
    try {
      const raw = await api.workspace.documentBlob(d.id)
      const type = (d.mimeType ?? raw.type).toLowerCase()
      if (inline && INLINE_SAFE.test(type)) {
        const blob = new Blob([raw], { type: type.startsWith('text/') ? 'text/plain;charset=utf-8' : type })
        const url = URL.createObjectURL(blob)
        if (tab) tab.location.href = url
        else window.open(url, '_blank', 'noopener')
        setTimeout(() => URL.revokeObjectURL(url), 5 * 60_000)
      } else {
        tab?.close()
        // Everything else is saved, never rendered in the app's origin
        const url = URL.createObjectURL(new Blob([raw], { type: 'application/octet-stream' }))
        const a = document.createElement('a')
        a.href = url
        a.download = d.name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_') || 'attachment'
        a.rel = 'noopener'
        document.body.appendChild(a); a.click(); a.remove()
        setTimeout(() => URL.revokeObjectURL(url), 60_000)
      }
    } catch (e) {
      tab?.close()
      throw e
    }
  } else if (d.url) {
    window.open(d.url, '_blank', 'noopener')
  }
  await api.workspace.markDocument(d.id, true).catch(() => {})
}

const errText = (e: unknown) => (e instanceof Error ? e.message.replace(/^API \d+: /, '') : String(e))

/** One document row: icon, name, where it came from, size, opened state, Open (confirming actionable links). */
export function DocumentRow({ d, onChanged, compact = false }: { d: DocumentView; onChanged: () => void; compact?: boolean }) {
  const [confirm, setConfirm] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const open = async () => {
    setError(null)
    try { await openDocument(d); onChanged() } catch (e) { setError(errText(e)) }
  }
  return (
    <li className={`doc-row${d.opened ? ' opened' : ''}${compact ? ' compact' : ''}`}>
      <span className="doc-icon" aria-hidden="true"><Icon name={docIcon(d)} size={16} /></span>
      <span className="doc-text">
        <span className="truncate strong" title={d.name}>{d.name}</span>
        {!compact && (
          <span className="muted small truncate">
            {d.from.sender ? `from ${d.from.sender.replace(/\s*<[^>]+>/, '')} · ` : ''}{fmtWhen(d.from.at)}{d.kind === 'file' && d.size ? ` · ${fmtSize(d.size)}` : ''}
          </span>
        )}
        {d.actionable && <span className="small doc-warning">Does something when opened</span>}
        {confirm && (
          <span className="row wrap small doc-confirm" role="group" aria-label={`Confirm opening ${d.name}`}>
            <span>This link does something when opened. Open anyway?</span>
            <button className="small" onClick={() => setConfirm(false)}>Cancel</button>
            <button className="small" onClick={() => { setConfirm(false); void open() }}>Open anyway</button>
          </span>
        )}
        {error && <span className="small alert" role="alert">{error}</span>}
      </span>
      {d.opened && <span className="doc-opened small muted" title="Opened"><Icon name="check" size={13} /><span className="sr-only">Opened</span></span>}
      <button className="small" aria-label={`Open ${d.name}`} onClick={() => (d.actionable ? setConfirm(true) : void open())}>Open</button>
    </li>
  )
}

export function MaterialsList({ docs, onChanged, label = 'Materials' }: { docs: DocumentView[]; onChanged: () => void; label?: string }) {
  if (docs.length === 0) return null
  const opened = docs.filter((d) => d.opened).length
  return (
    <div className="materials">
      <div className="row between">
        <span className="section-label">{label} · {docs.length}</span>
        {opened > 0 && <span className="small muted">{opened} opened</span>}
      </div>
      <ul className="doc-list">{docs.map((d) => <DocumentRow key={d.id} d={d} onChanged={onChanged} />)}</ul>
    </div>
  )
}

/** "2 of 4 read" for a materials prep task. */
export const checklistProgress = (t: Pick<CommitmentView, 'checklist'>) => {
  const c = t.checklist ?? []
  return c.length ? `${c.filter((i) => i.done).length} of ${c.length} read` : null
}

export function ChecklistItemBadge({ task }: { task: Pick<CommitmentView, 'checklist'> }) {
  const text = checklistProgress(task)
  if (!text) return null
  const c = task.checklist ?? []
  return <span className={`pill small${c.every((i) => i.done) ? ' ok' : ''}`}>{text}</span>
}

/**
 * A prep task's checklist: tick items by hand or by opening them. `docs` (when known) lets each item
 * open its document; without it the checkbox still works.
 */
export function Checklist({ task, docs, onChanged }: { task: CommitmentView; docs?: DocumentView[] | undefined; onChanged: () => void }) {
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [confirm, setConfirm] = useState<string | null>(null)
  const byId = new Map((docs ?? []).map((d) => [d.id, d]))
  const toggle = async (documentId: string, done: boolean) => {
    setBusy(documentId); setError(null)
    try { await api.workspace.markDocument(documentId, done); onChanged() } catch (e) { setError(errText(e)) } finally { setBusy(null) }
  }
  const open = async (d: DocumentView) => {
    setConfirm(null)
    try { await openDocument(d); onChanged() } catch (e) { setError(errText(e)) }
  }
  return (
    <ul className="checklist" aria-label={`Checklist for ${task.title}`}>
      {(task.checklist ?? []).map((i) => {
        const d = byId.get(i.documentId)
        return (
          <li key={i.documentId} className={`row${i.done ? ' done' : ''}`}>
            <label className="row check-label">
              <input type="checkbox" checked={i.done} disabled={busy === i.documentId} onChange={(e) => void toggle(i.documentId, e.target.checked)} />
              {d && <span className="doc-icon" aria-hidden="true"><Icon name={docIcon(d)} size={13} /></span>}
              <span className={`truncate${i.done ? ' done-text' : ''}`} title={i.label}>{i.label}</span>
            </label>
            {d && <button className="small" aria-label={`Open ${i.label}`} onClick={() => (d.actionable ? setConfirm(d.id) : void open(d))}>Open</button>}
            {d && confirm === d.id && (
              <span className="row wrap small doc-confirm" role="group" aria-label={`Confirm opening ${i.label}`}>
                <span>This link does something when opened. Open anyway?</span>
                <button className="small" onClick={() => setConfirm(null)}>Cancel</button>
                <button className="small" onClick={() => void open(d)}>Open anyway</button>
              </span>
            )}
          </li>
        )
      })}
      {error && <li className="small alert" role="alert">{error}</li>}
    </ul>
  )
}

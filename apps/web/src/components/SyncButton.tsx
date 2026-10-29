import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import type { SyncStatus } from '@weftotum/schema'
import { api } from '../api'
import { Icon } from './Icon'
import { usePreferences } from './preferences'

/** Fired after the Sync button finishes, so the screens on view reload what came in */
export const SYNCED = 'weftotum:synced'

function ago(iso: string | null, now = Date.now()): string {
  if (!iso) return 'not synced yet'
  const min = Math.round((now - Date.parse(iso)) / 60_000)
  if (min < 1) return 'synced just now'
  if (min < 60) return `synced ${min} min ago`
  const h = Math.round(min / 60)
  return h < 24 ? `synced ${h} h ago` : `synced ${Math.round(h / 24)} d ago`
}

/**
 * Sync now, in the top bar: mail, chat and calendars, all accounts at once. Says how current things
 * are on hover, and which accounts need to sign in again when Google refuses them.
 */
export function SyncButton() {
  const { prefs } = usePreferences()
  const [status, setStatus] = useState<SyncStatus | null>(null)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<{ text: string; kind: 'ok' | 'err' } | null>(null)
  const noteTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const [, tick] = useState(0)

  const load = useCallback(() => { api.sync.status().then(setStatus, () => {}) }, [])
  useEffect(() => {
    load()
    // Background syncs move the time along; the label re-reads it each minute
    const t = setInterval(() => { load(); tick((n) => n + 1) }, 60_000)
    return () => clearInterval(t)
  }, [load])

  const show = (text: string, kind: 'ok' | 'err') => {
    setNote({ text, kind })
    clearTimeout(noteTimer.current)
    noteTimer.current = setTimeout(() => setNote(null), kind === 'ok' ? 4000 : 8000)
  }

  async function sync() {
    if (busy) return
    setBusy(true)
    setNote(null)
    try {
      const r = await api.sync.now()
      if (r.errors.length) show(`${r.errors.length} ${r.errors.length === 1 ? 'source' : 'sources'} failed: ${r.errors[0]!.error}`, 'err')
      else if (r.connections === 0 && !r.needsSignIn.length) show('Nothing connected yet', 'err')
      else show(r.fetched ? `${r.fetched} new` : 'Up to date', 'ok')
      window.dispatchEvent(new Event(SYNCED))
    } catch (e) {
      show(e instanceof Error ? e.message : String(e), 'err')
    } finally {
      setBusy(false)
      load()
    }
  }

  const signIn = status?.needsSignIn ?? []
  const label = `Sync now · ${busy ? 'syncing…' : ago(status?.lastSyncedAt ?? null)}${prefs.autoSync ? '' : ' · background sync is off'}`
  return (
    <span className="sync-anchor">
      {signIn.length > 0 && (
        <Link className="sync-signin" to="/settings#setup" title={signIn.join(', ')}>
          {signIn.length} {signIn.length === 1 ? 'account needs' : 'accounts need'} sign-in
        </Link>
      )}
      {note && <span className={`sync-note ${note.kind}`} role="status">{note.text}</span>}
      <button type="button" className={`sync-btn${busy ? ' busy' : ''}${prefs.autoSync ? '' : ' manual'}`} onClick={() => void sync()}
        aria-label={label} title={label} aria-busy={busy} data-testid="sync-now">
        <Icon name="sync" size={17} />
      </button>
    </span>
  )
}

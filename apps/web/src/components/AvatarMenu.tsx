import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { useNavigate } from 'react-router'
import { APP_NAME } from '@weftotum/ui-core'
import { initialsFor, providerLabel, useAccount } from './account'

/**
 * The account button at the right end of the top bar: your initials, opening a menu with who you
 * are, Settings, About, Admin (superusers, when the console has an address) and Sign out. A menu
 * button in the ARIA sense: arrow keys move, Esc and clicking elsewhere close it.
 */
export function AvatarMenu() {
  const { me, signOut } = useAccount()
  const [open, setOpen] = useState(false)
  const [about, setAbout] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const navigate = useNavigate()
  const adminUrl = import.meta.env.VITE_ADMIN_URL as string | undefined
  const local = me?.mode === 'local' || !signOut

  const items = () => [...(menu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])]
  const focusItem = (i: number) => { const list = items(); list[(i + list.length) % list.length]?.focus() }

  useEffect(() => {
    if (!open) return
    focusItem(0)
    const away = (e: MouseEvent) => {
      if (!menu.current?.contains(e.target as Node) && !button.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', away)
    return () => document.removeEventListener('mousedown', away)
  }, [open])

  const close = (refocus = true) => { setOpen(false); if (refocus) button.current?.focus() }
  const onMenuKey = (e: ReactKeyboardEvent) => {
    const list = items()
    const i = list.indexOf(document.activeElement as HTMLElement)
    if (e.key === 'ArrowDown') { e.preventDefault(); focusItem(i + 1) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); focusItem(i - 1) }
    else if (e.key === 'Home') { e.preventDefault(); focusItem(0) }
    else if (e.key === 'End') { e.preventDefault(); focusItem(list.length - 1) }
    else if (e.key === 'Escape') { e.preventDefault(); close() }
    else if (e.key === 'Tab') close(false)
  }
  const onButtonKey = (e: ReactKeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setOpen(true) }
  }
  const go = (f: () => void) => () => { close(false); f() }

  const name = me?.displayName ?? (local ? 'Local user' : 'Your account')
  const sub = me?.contact ?? (local ? 'Local mode · no sign-in' : '')
  return (
    <span className="avatar-anchor">
      <button ref={button} className="avatar" aria-haspopup="menu" aria-expanded={open} aria-controls="account-menu" aria-label={`Account: ${name}`} title={name}
        onClick={() => setOpen(!open)} onKeyDown={onButtonKey}>
        <span aria-hidden="true">{initialsFor(me)}</span>
      </button>
      {open && (
        <div ref={menu} id="account-menu" className="menu account-menu" role="menu" aria-label="Account" onKeyDown={onMenuKey}>
          <div className="account-head" role="presentation">
            <span className="strong truncate">{name}</span>
            {sub && <span className="muted small truncate">{sub}</span>}
          </div>
          <button role="menuitem" tabIndex={-1} onClick={go(() => navigate('/settings#account'))}>Settings</button>
          <button role="menuitem" tabIndex={-1} onClick={go(() => setAbout(true))}>About {APP_NAME}</button>
          {me?.role === 'superuser' && adminUrl && (
            <a role="menuitem" tabIndex={-1} href={adminUrl} target="_blank" rel="noreferrer" onClick={() => close(false)}>Admin console</a>
          )}
          <div className="menu-sep" role="separator" />
          {local
            ? <span className="muted small account-note" role="note">Local mode · no sign-in</span>
            : <button role="menuitem" tabIndex={-1} onClick={go(() => void signOut?.())}>Sign out</button>}
        </div>
      )}
      {about && <AboutDialog onClose={() => { setAbout(false); button.current?.focus() }} />}
    </span>
  )
}

/** Version, mode, how you signed in, your user id, and where your data lives */
export function AboutDialog({ onClose }: { onClose: () => void }) {
  const { me } = useAccount()
  const box = useRef<HTMLDivElement>(null)
  const [copied, setCopied] = useState(false)
  const version = (import.meta.env.VITE_APP_VERSION as string | undefined) ?? null
  const sha = (import.meta.env.VITE_BUILD_SHA as string | undefined) ?? null
  const local = me?.mode !== 'cloud'

  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null
    box.current?.querySelector<HTMLElement>('button')?.focus()
    return () => prev?.focus?.()
  }, [])
  // Focus stays inside the dialog; Esc closes it
  const onKey = (e: ReactKeyboardEvent) => {
    if (e.key === 'Escape') { e.preventDefault(); onClose(); return }
    if (e.key !== 'Tab') return
    const f = [...(box.current?.querySelectorAll<HTMLElement>('button, a[href], input, select, textarea, [tabindex]:not([tabindex="-1"])') ?? [])]
    if (f.length === 0) return
    const first = f[0]!, last = f.at(-1)!
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus() }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus() }
  }
  const copy = () => { if (me) void navigator.clipboard?.writeText(me.id).then(() => setCopied(true), () => {}) }

  return (
    <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div ref={box} className="modal card" role="dialog" aria-modal="true" aria-labelledby="about-title" onKeyDown={onKey}>
        <div className="row between">
          <h2 id="about-title" style={{ margin: 0 }}>About {APP_NAME}</h2>
          <button className="icon" aria-label="Close" onClick={onClose}>×</button>
        </div>
        <dl className="about-list">
          <dt>Version</dt><dd>{version ? `${version}${sha ? ` (${sha.slice(0, 7)})` : ''}` : sha ? sha.slice(0, 7) : 'development'}</dd>
          <dt>Mode</dt><dd>{local ? 'Local: one person, no sign-in' : 'Cloud'}</dd>
          <dt>Signed in with</dt><dd>{providerLabel(me?.provider)}</dd>
          <dt>Your user id</dt>
          <dd className="row wrap">
            <code className="user-id">{me?.id ?? '…'}</code>
            <button className="small" onClick={copy} disabled={!me}>{copied ? 'Copied' : 'Copy'}</button>
          </dd>
          <dt>Your data</dt><dd>{local ? 'Stored on this computer.' : 'Stored in the hosted database.'}</dd>
        </dl>
        <p className="muted small">
          {local
            ? 'Local mode has one built-in account and no sign-in, so it only accepts connections from this computer.'
            : 'Your email or mobile number is stored only as a keyed one-way hash, which your user id is made from, plus an encrypted copy so you can be shown who you are.'}
        </p>
      </div>
    </div>
  )
}

import { useEffect, useMemo, useRef, useState } from 'react'
import { COLOR_TOKENS, type TaskboardOptions, type TaskboardRules, type TaskboardView } from '@weftotum/schema'

/** What the switcher needs to show counts: the to-do view carries these */
export type BoardCounts = { counts: { all: number; unsorted: number }; boards: { id: string; count: number }[] }
import { api } from '../../api'

export const tokenColor = (token: string | null | undefined) => (token ? `var(--${token})` : 'var(--group-none)')
const EMPTY: TaskboardRules = { include: { sourceIds: [], tagIds: [], projectIds: [], personIds: [] }, exclude: { sourceIds: [], tagIds: [], projectIds: [], personIds: [] } }

/** Starter boards offered on first run: created empty, with a suggested colour, and the editor opens */
export const STARTERS = [
  { name: 'Work', colorToken: 'group-0' as const, hint: 'Your work accounts, projects and colleagues' },
  { name: 'PTA', colorToken: 'group-4' as const, hint: 'School, teachers and volunteering' },
  { name: 'Home', colorToken: 'group-2' as const, hint: 'Family, the house, personal mail' },
]

/**
 * The board switcher: the lens over the one graph. All shows everything; each board shows what its
 * rules pick; Unsorted shows what no board claims (a nudge to add a rule).
 */
export function BoardSwitcher(p: {
  lens: string
  boards: TaskboardView[]
  view: BoardCounts | null
  onLens: (id: string) => void
  onNew: () => void
  onEdit: (b: TaskboardView) => void
}) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const off = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false) }
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', off); document.addEventListener('keydown', esc)
    return () => { document.removeEventListener('mousedown', off); document.removeEventListener('keydown', esc) }
  }, [open])
  const count = (id: string) => (id === 'all' ? p.view?.counts.all : id === 'unsorted' ? p.view?.counts.unsorted : p.view?.boards.find((b) => b.id === id)?.count)
  const current = p.boards.find((b) => b.id === p.lens)
  const name = current?.name ?? (p.lens === 'unsorted' ? 'Unsorted' : 'All')
  const pick = (id: string) => { setOpen(false); p.onLens(id) }
  const row = (id: string, label: string, color: string | null, hint?: string) => (
    <button role="menuitemradio" aria-checked={p.lens === id} className={`board-row${p.lens === id ? ' on' : ''}`} onClick={() => pick(id)} title={hint}>
      <span className="swatch-dot" style={{ ['--g' as string]: color ?? 'var(--group-none)' }} aria-hidden="true" />
      <span className="board-row-name">{label}</span>
      <span className="muted small">{count(id) ?? ''}</span>
    </button>
  )
  return (
    <div className="board-switcher" ref={ref}>
      <button className="board-current" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)} aria-label={`Taskboard: ${name}`}>
        <span className="swatch-dot" style={{ ['--g' as string]: current ? tokenColor(current.colorToken) : 'var(--group-none)' }} aria-hidden="true" />
        <span className="strong">{name}</span>
        <span className="muted small">{count(p.lens) ?? ''}</span>
        <span aria-hidden="true" className="caret">▾</span>
      </button>
      {open && (
        <div className="menu board-menu" role="menu" aria-label="Taskboards">
          {row('all', 'All', null, 'Everything, no lens')}
          {p.boards.map((b) => <div key={b.id}>{row(b.id, b.name, tokenColor(b.colorToken))}</div>)}
          {row('unsorted', 'Unsorted', null, 'What no board claims: add a rule to sort it')}
          <div className="menu-sep" role="separator" />
          <button role="menuitem" className="board-row" onClick={() => { setOpen(false); p.onNew() }}>New board…</button>
          {current && <button role="menuitem" className="board-row" onClick={() => { setOpen(false); p.onEdit(current) }}>Edit {current.name}…</button>}
        </div>
      )}
    </div>
  )
}

/** First run: no boards yet. Offer starters; All stays available. */
export function StarterBoards({ onStart }: { onStart: (s: (typeof STARTERS)[number]) => void }) {
  return (
    <div className="board-starters" role="group" aria-label="Start a taskboard">
      <span className="small"><span className="strong">Taskboards</span> <span className="muted">are lenses over everything: one account can feed several. Start one:</span></span>
      {STARTERS.map((s) => (
        <button key={s.name} className="small" title={s.hint} onClick={() => onStart(s)}>
          <span className="swatch-dot" style={{ ['--g' as string]: tokenColor(s.colorToken) }} aria-hidden="true" />{s.name}
        </button>
      ))}
    </div>
  )
}

type Kind = 'sourceIds' | 'tagIds' | 'projectIds' | 'personIds'
const PICKERS: { kind: Kind; label: string; from: keyof TaskboardOptions }[] = [
  { kind: 'sourceIds', label: 'Sources', from: 'sources' },
  { kind: 'tagIds', label: 'Tags', from: 'tags' },
  { kind: 'projectIds', label: 'Projects', from: 'projects' },
  { kind: 'personIds', label: 'People', from: 'people' },
]

/**
 * The board editor: name, colour, and four pickers (Sources, Tags, Projects, People). Each row is
 * off, Include or Exclude. An item is on the board if it matches any include and no exclude. The
 * count updates as you change the rules.
 */
export function BoardEditor(p: { board: TaskboardView; onSaved: (b: TaskboardView) => void; onDeleted: (id: string) => void; onClose: () => void }) {
  const [name, setName] = useState(p.board.name)
  const [color, setColor] = useState(p.board.colorToken)
  const [rules, setRules] = useState<TaskboardRules>(p.board.rules ?? EMPTY)
  const [options, setOptions] = useState<TaskboardOptions | null>(null)
  const [tab, setTab] = useState<Kind>('sourceIds')
  const [q, setQ] = useState('')
  const [count, setCount] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const nameRef = useRef<HTMLInputElement>(null)

  useEffect(() => { nameRef.current?.focus(); nameRef.current?.select() }, [])
  useEffect(() => { api.taskboards.options().then(setOptions, (e) => setError(String(e))) }, [])
  useEffect(() => {
    const t = setTimeout(() => { api.taskboards.preview(rules).then((r) => setCount(r.count), () => setCount(null)) }, 300)
    return () => clearTimeout(t)
  }, [rules])
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') p.onClose() }
    window.addEventListener('keydown', esc)
    return () => window.removeEventListener('keydown', esc)
  }, [p])

  const picker = PICKERS.find((x) => x.kind === tab)!
  const list = useMemo(() => {
    const all = (options?.[picker.from] ?? []) as { id: string; label: string; group?: string; detail?: string | null }[]
    const needle = q.trim().toLowerCase()
    return needle ? all.filter((o) => `${o.label} ${o.group ?? ''} ${o.detail ?? ''}`.toLowerCase().includes(needle)) : all
  }, [options, picker, q])
  const stateOf = (id: string) => (rules.include[tab].includes(id) ? 'include' : rules.exclude[tab].includes(id) ? 'exclude' : 'off')
  const setState = (id: string, s: 'off' | 'include' | 'exclude') => {
    const drop = (xs: string[]) => xs.filter((x) => x !== id)
    setRules({
      include: { ...rules.include, [tab]: s === 'include' ? [...drop(rules.include[tab]), id] : drop(rules.include[tab]) },
      exclude: { ...rules.exclude, [tab]: s === 'exclude' ? [...drop(rules.exclude[tab]), id] : drop(rules.exclude[tab]) },
    })
  }
  const picked = (k: Kind) => rules.include[k].length + rules.exclude[k].length

  const save = async () => {
    setError(null)
    try { p.onSaved(await api.taskboards.update(p.board.id, { name: name.trim() || p.board.name, colorToken: color as (typeof COLOR_TOKENS)[number], rules })) }
    catch (e) { setError(e instanceof Error ? e.message : String(e)) }
  }
  const remove = async () => {
    try { await api.taskboards.remove(p.board.id); p.onDeleted(p.board.id) } catch (e) { setError(String(e)) }
  }

  return (
    <aside className="board-editor" role="dialog" aria-label={`Edit board ${p.board.name}`}>
      <header className="row between">
        <h2>Edit board</h2>
        <button className="icon" aria-label="Close board editor" onClick={p.onClose}>✕</button>
      </header>
      <label className="board-field"><span className="small muted">Name</span>
        <input ref={nameRef} value={name} maxLength={60} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void save() }} />
      </label>
      <div className="board-field">
        <span className="small muted">Colour</span>
        <span className="swatches" role="radiogroup" aria-label="Board colour">
          {COLOR_TOKENS.map((t) => (
            <button key={t} type="button" role="radio" aria-checked={color === t} aria-label={`Colour ${Number(t.slice(6)) + 1}`} className={`swatch${color === t ? ' on' : ''}`} style={{ background: tokenColor(t) }} onClick={() => setColor(t)} />
          ))}
        </span>
      </div>
      <div className="board-tabs" role="tablist" aria-label="Rules">
        {PICKERS.map((x) => (
          <button key={x.kind} role="tab" aria-selected={tab === x.kind} className={tab === x.kind ? 'on' : ''} onClick={() => { setTab(x.kind); setQ('') }}>
            {x.label}{picked(x.kind) ? <span className="pill small">{picked(x.kind)}</span> : null}
          </button>
        ))}
      </div>
      <input className="board-search" type="search" aria-label={`Search ${picker.label.toLowerCase()}`} placeholder={`Search ${picker.label.toLowerCase()}`} value={q} onChange={(e) => setQ(e.target.value)} />
      <ul className="board-picks" aria-label={picker.label}>
        {!options && <li className="muted small">Loading…</li>}
        {list.map((o) => {
          const s = stateOf(o.id)
          return (
            <li key={o.id} className={`board-pick ${s}`}>
              <span className="board-pick-text">
                <span className="truncate">{o.label}</span>
                {(o.group || o.detail) && <span className="muted small truncate">{o.group ?? o.detail}</span>}
              </span>
              <span className="segmented tiny" role="radiogroup" aria-label={`${o.label}`}>
                {(['off', 'include', 'exclude'] as const).map((v) => (
                  <button key={v} role="radio" aria-checked={s === v} className={s === v ? 'on' : ''} onClick={() => setState(o.id, v)}>{v === 'off' ? '—' : v === 'include' ? 'Include' : 'Exclude'}</button>
                ))}
              </span>
            </li>
          )
        })}
        {options && list.length === 0 && <li className="muted small">Nothing matches.</li>}
      </ul>
      <p className="small board-count" aria-live="polite">
        {count === null ? '…' : count === 0 ? 'This board would show nothing yet. Include a source, tag, project or person.' : `This board would show ${count} item${count === 1 ? '' : 's'}.`}
      </p>
      {error && <p className="alert small" role="alert">{error}</p>}
      <footer className="row between">
        {confirmDelete
          ? <span className="row small">Delete this board? Its items stay. <button onClick={() => setConfirmDelete(false)}>Cancel</button><button className="danger-outline" onClick={() => void remove()}>Delete board</button></span>
          : <button className="danger-outline small" onClick={() => setConfirmDelete(true)}>Delete board…</button>}
        <span className="row">
          <button onClick={p.onClose}>Cancel</button>
          <button className="primary" onClick={() => void save()}>Save</button>
        </span>
      </footer>
    </aside>
  )
}

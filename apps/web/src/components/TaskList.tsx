import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { matchesTerms, parseTerms } from './match'
import { usePreferences } from './preferences'
import type { CommitmentView, DocumentView, ProjectView, UpdateCommitment } from '@weftotum/schema'
import { api } from '../api'
import { Icon } from './Icon'
import { Checklist, ChecklistItemBadge } from './Materials'
import type { SourceFilter } from './SourcesPanel'
import { dayLabel, startOfDay } from './period'
import { fmtRange, fmtWhen, fromLocalInput, isOverdue, laterOptions, toLocalInput } from './time'

export type Disposition = 'reply' | 'generate' | 'begin' | 'prep' | 'followup'

/** When a task happens: a meeting's start, otherwise its due time. */
const timeOf = (t: CommitmentView) => (t.kind === 'meeting' ? (t.startsAt ?? t.dueAt) : t.dueAt) ?? null
const isChild = (t: CommitmentView) => t.kind === 'prep' || t.kind === 'followup'

type Section = { key: string; label: string; kind: 'overdue' | 'day' | 'undated'; tasks: CommitmentView[] }

/**
 * Center column: the ordered task list for the period chosen in the calendar strip. Tasks are grouped
 * under a header for each day (plus Overdue and No date when the period includes today), prep and
 * follow-ups sit indented under their meeting, and each row has a disposition rail on its right edge.
 * Completed tasks for the period collect below.
 */
export function TaskList(p: {
  tasks: CommitmentView[] | null
  completed: CommitmentView[]
  period: { from: Date; to: Date }
  filter: SourceFilter
  onClearFilter: () => void
  selectedId: string | null
  onSelect: (id: string) => void
  onDisposition: (task: CommitmentView, d: Disposition) => void
  sourceUrl: (task: CommitmentView) => string | null
  onChanged: () => void
  /** Called with the ids removed, so the page can clear a selection that no longer exists */
  onDeleted?: (ids: string[]) => void
  /** Bring a task into view (e.g. a meeting clicked in the calendar strip); a new nonce each time */
  reveal?: { id: string; nonce: number } | null
}) {
  const [title, setTitle] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [showDone, setShowDone] = useState(false)

  const [editId, setEditId] = useState<string | null>(null)
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({})
  const [query, setQuery] = useState('')
  const queryRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const terms = parseTerms(query)
  const searching = terms.length > 0
  const hit = (t: CommitmentView) => matchesTerms(t, terms)

  // A meeting clicked in the strip: make sure nothing hides it, open it, scroll to it and flash it
  useEffect(() => {
    const r = p.reveal
    if (!r) return
    const open = (p.tasks ?? []).find((t) => t.id === r.id)
    if (open && !matchesTerms(open, parseTerms(query))) setQuery('')
    if (!open && p.completed.some((t) => t.id === r.id)) setShowDone(true)
    setCollapsed((c) => ({ ...c, [r.id]: false }))
    let tries = 0
    const find = () => {
      const el = listRef.current?.querySelector<HTMLElement>(`[data-task-id="${CSS.escape(r.id)}"]`)
      if (!el) { if (++tries < 10) requestAnimationFrame(find); return }
      el.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
      el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash')
      setTimeout(() => el.classList.remove('flash'), 1600)
    }
    requestAnimationFrame(find)
  }, [p.reveal?.nonce])

  // "/" jumps to the filter from anywhere on the page that is not already a text field
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return
      const el = e.target as HTMLElement | null
      if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return
      e.preventDefault()
      queryRef.current?.focus()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const { from, to } = p.period
  const now = new Date()
  const includesNow = now >= from && now < to
  const all = (p.tasks ?? []).filter((t) => !p.filter || p.filter.taskIds.includes(t.id))
  const inPeriod = (t: CommitmentView) => {
    const at = timeOf(t)
    return !!at && new Date(at) >= from && new Date(at) < to
  }
  const overdue = (t: CommitmentView) => {
    const at = timeOf(t)
    return includesNow && !!at && new Date(at) < from
  }
  const undated = (t: CommitmentView) => includesNow && !timeOf(t)
  // The filter searches every day, not just the period on screen
  const shown = (t: CommitmentView) => searching || inPeriod(t) || overdue(t) || undated(t)

  // Prep and follow-ups ride with their meeting when the meeting is shown, whatever their own date
  const meetingRow = new Map(all.filter((t) => t.kind === 'meeting' && t.meetingId && shown(t)).map((t) => [t.meetingId!, t.id]))
  const childrenOf = new Map<string, CommitmentView[]>()
  for (const t of all) {
    const parent = isChild(t) && t.meetingId ? meetingRow.get(t.meetingId) : undefined
    if (parent) childrenOf.set(parent, [...(childrenOf.get(parent) ?? []), t])
  }
  // While filtering, a meeting stays when it or any of its prep and follow-ups match; a matching
  // meeting keeps all of them, otherwise only the matching ones show
  if (searching) {
    for (const [parentId, list] of childrenOf) {
      const parent = all.find((t) => t.id === parentId)
      if (!parent || !hit(parent)) childrenOf.set(parentId, list.filter(hit))
    }
  }
  for (const list of childrenOf.values()) list.sort((a, b) => (a.kind === b.kind ? (timeOf(a) ?? '').localeCompare(timeOf(b) ?? '') : a.kind === 'prep' ? -1 : 1))
  const nested = new Set(all.filter((t) => isChild(t) && t.meetingId && meetingRow.has(t.meetingId)).map((t) => t.id))
  const top = all.filter((t) => !nested.has(t.id) && shown(t) && (!searching || hit(t) || (childrenOf.get(t.id)?.length ?? 0) > 0)).sort((a, b) => (timeOf(a) ?? '\uffff').localeCompare(timeOf(b) ?? '\uffff'))

  const sections: Section[] = []
  // While filtering: anything dated before today is overdue, then every day with a match, then no date
  const today = startOfDay(now)
  const isOverdue = (t: CommitmentView) => (searching ? !!timeOf(t) && new Date(timeOf(t)!) < today : overdue(t))
  const isDated = (t: CommitmentView) => (searching ? !!timeOf(t) && new Date(timeOf(t)!) >= today : inPeriod(t))
  const isUndated = (t: CommitmentView) => (searching ? !timeOf(t) : undated(t))
  const od = top.filter(isOverdue)
  if (od.length) sections.push({ key: 'overdue', label: 'Overdue', kind: 'overdue', tasks: od })
  for (const t of top.filter(isDated)) {
    const day = startOfDay(new Date(timeOf(t)!))
    const key = `day:${day.getTime()}`
    const last = sections.at(-1)
    if (last?.key === key) last.tasks.push(t)
    else sections.push({ key, label: dayLabel(day, now), kind: 'day', tasks: [t] })
  }
  // Within the period, every day gets its header even when empty, so the feed reads as a calendar
  if (!searching && p.period.to.getTime() - p.period.from.getTime() <= 86_400_000 * 1.5 && !sections.some((x) => x.kind === 'day')) {
    sections.push({ key: `day:${from.getTime()}`, label: dayLabel(from, now), kind: 'day', tasks: [] })
  }
  const nd = top.filter(isUndated)
  if (nd.length) sections.push({ key: 'undated', label: 'No date', kind: 'undated', tasks: nd })

  const completedInPeriod = p.completed.filter((t) => searching ? hit(t) : !!t.completedAt && new Date(t.completedAt) >= from && new Date(t.completedAt) < to)
  const openShown = top.length + top.reduce((n, t) => n + (childrenOf.get(t.id)?.length ?? 0), 0)

  async function add(e: FormEvent) {
    e.preventDefault()
    if (!title.trim()) return
    try {
      await api.commitments.create({ title: title.trim(), priority: 0 })
      setTitle('')
      p.onChanged()
    } catch (err) { setError(String(err)) }
  }

  const update = (id: string, patch: UpdateCommitment) => api.commitments.update(id, patch).then(p.onChanged, (e) => setError(String(e)))

  const addLinked = async (t: CommitmentView, kind: 'prep' | 'followup') => {
    try {
      const created = await api.workspace.addLinked(t.id, kind)
      setEditId(created.id)
      p.onChanged()
    } catch (err) { setError(String(err)) }
  }

  const remove = async (t: CommitmentView) => {
    try {
      const { deleted } = await api.commitments.remove(t.id)
      p.onDeleted?.(deleted)
      p.onChanged()
    } catch (err) { setError(String(err)) }
  }

  const one = (t: CommitmentView, child = false, lastChild = false) => (
    <TaskRow key={t.id} t={t} child={child} lastChild={lastChild} selected={p.selectedId === t.id} startEditing={editId === t.id} onEditDone={() => setEditId(null)}
      onSelect={() => p.onSelect(t.id)} update={(patch) => update(t.id, patch)}
      onDisposition={(d) => (d === 'prep' || d === 'followup' ? void addLinked(t, d) : p.onDisposition(t, d))} sourceUrl={p.sourceUrl(t)} onChanged={p.onChanged} onDelete={() => remove(t)} />
  )
  const one2 = (t: CommitmentView, extra: Partial<RowProps> = {}) => (
    <TaskRow key={t.id} t={t} child={false} selected={p.selectedId === t.id} startEditing={editId === t.id} onEditDone={() => setEditId(null)}
      onSelect={() => p.onSelect(t.id)} update={(patch) => update(t.id, patch)}
      onDisposition={(d) => (d === 'prep' || d === 'followup' ? void addLinked(t, d) : p.onDisposition(t, d))} sourceUrl={p.sourceUrl(t)} onChanged={p.onChanged} onDelete={() => remove(t)} {...extra} />
  )
  const row = (t: CommitmentView) => {
    const kids = childrenOf.get(t.id) ?? []
    if (kids.length === 0) return [one(t)]
    // Matches inside a collapsed meeting would be invisible, so filtering opens it
    const isCollapsed = !searching && (collapsed[t.id] ?? false)
    const prepN = kids.filter((k) => k.kind === 'prep').length
    const fuN = kids.length - prepN
    const summary = [prepN ? `${prepN} prep` : null, fuN ? `${fuN} follow-up${fuN > 1 ? 's' : ''}` : null].filter(Boolean).join(' · ')
    return [
      one2(t, { childCount: kids.length, collapsed: isCollapsed, childSummary: summary, onToggle: () => setCollapsed({ ...collapsed, [t.id]: !isCollapsed }) }),
      ...(isCollapsed ? [] : kids.map((c, i) => one(c, true, i === kids.length - 1))),
    ]
  }

  return (
    <section className="panel center" aria-labelledby="tasks-heading">
      <header className="panel-head">
        <h2 id="tasks-heading">Commitments</h2>
        {p.filter && (
          <span className="chip">
            {p.filter.label}
            <button aria-label={`Clear filter ${p.filter.label}`} onClick={p.onClearFilter}><Icon name="x" size={12} /></button>
          </span>
        )}
        <div className={`task-filter${searching ? ' active' : ''}`} role="search">
          <Icon name="search" size={14} />
          <input ref={queryRef} type="search" aria-label="Filter commitments" placeholder="Filter  /" value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Escape') { setQuery(''); e.currentTarget.blur() } }} />
          {searching && <span className="muted small" aria-live="polite" title="Across all days">{openShown} match{openShown === 1 ? '' : 'es'}</span>}
          {query && <button className="icon" aria-label="Clear commitment filter" onClick={() => { setQuery(''); queryRef.current?.focus() }}><Icon name="x" size={12} /></button>}
        </div>
      </header>
      <div className="panel-body" ref={listRef}>
        <form onSubmit={add} className="row add">
          <input aria-label="New commitment" placeholder="What needs doing? Add “due by Friday 3pm” to set a date" value={title} onChange={(e) => setTitle(e.target.value)} />
          <button className="primary" type="submit">Add</button>
        </form>
        {error && <p className="muted alert" role="alert">{error}</p>}
        {p.tasks === null && <p className="muted">Loading…</p>}

        {sections.map((sec) => (
          <div key={sec.key} className="day-section">
            <h3 className={`day-head${sec.kind === 'overdue' ? ' overdue' : ''}`}>{sec.label}{sec.tasks.length > 0 && <span className="muted small"> · {sec.tasks.length}</span>}</h3>
            {sec.tasks.length > 0 ? <ul className="tasks">{sec.tasks.flatMap(row)}</ul> : <p className="muted small empty-day">Nothing scheduled.</p>}
          </div>
        ))}
        {p.tasks?.length === 0 && <p className="muted">Nothing to do. Connect a source on the Setup page, or add something above.</p>}
        {!searching && p.filter && top.length === 0 && p.tasks && p.tasks.length > 0 && <p className="muted">No open tasks from {p.filter.label} in this period.</p>}
        {searching && top.length === 0 && p.tasks && p.tasks.length > 0 && <p className="muted">No open commitments match “{query.trim()}”{p.filter ? ` in ${p.filter.label}` : ''}.</p>}

        <div className="completed">
          <button className="section-toggle" aria-expanded={showDone} onClick={() => setShowDone(!showDone)}>
            {showDone ? '▾' : '▸'} Completed tasks{searching ? ' matching' : ''} <span className="pill small">{completedInPeriod.length}</span>
          </button>
          {showDone && (
            <ul className="tasks done">
              {completedInPeriod.map((t) => (
                <li key={t.id} data-task-id={t.id} className="task done">
                  <div className="task-main">
                    <span className="title">{t.title}</span>
                    <span className="muted small">Completed {fmtWhen(t.completedAt)}</span>
                  </div>
                  <div className="rail">
                    <button className="icon" aria-label={`Uncomplete ${t.title}`} title="Uncomplete" onClick={() => update(t.id, { status: 'open' })}><Icon name="undo" size={14} /></button>
                    <DeleteButton t={t} subtasks={0} onDelete={() => remove(t)} />
                  </div>
                </li>
              ))}
              {completedInPeriod.length === 0 && <li className="muted small">{searching ? 'No completed tasks match.' : 'Nothing completed in this period.'}</li>}
            </ul>
          )}
        </div>
      </div>
    </section>
  )
}

type RowProps = {
  t: CommitmentView
  child: boolean
  /** Last subtask under its meeting: the connector line ends here */
  lastChild?: boolean
  startEditing: boolean
  onEditDone: () => void
  selected: boolean
  onSelect: () => void
  update: (patch: UpdateCommitment) => Promise<unknown>
  onDisposition: (d: Disposition) => void
  sourceUrl: string | null
  /** Meetings with prep or follow-ups: the open/close arrow on the left */
  childCount?: number
  collapsed?: boolean
  childSummary?: string
  onToggle?: () => void
  onDelete: () => Promise<void>
  onChanged: () => void
}

function TaskRow({ t, child, lastChild = false, selected, startEditing, onEditDone, onSelect, update, onDisposition, sourceUrl, childCount = 0, collapsed = false, childSummary, onToggle, onDelete, onChanged }: RowProps) {
  const [editing, setEditingState] = useState(startEditing)
  useEffect(() => { if (startEditing) setEditingState(true) }, [startEditing])
  const setEditing = (v: boolean) => { setEditingState(v); if (!v) onEditDone() }
  const [later, setLater] = useState(false)
  const [checklistOpen, setChecklistOpen] = useState(false)
  // The checklist's documents, fetched when it is first opened, so each item can be opened from here
  const [docs, setDocs] = useState<DocumentView[] | undefined>(undefined)
  const toggleChecklist = () => {
    setChecklistOpen(!checklistOpen)
    if (!docs) api.workspace.task(t.id).then((c) => setDocs(c.materials ?? []), () => setDocs([]))
  }
  const proposed = t.status === 'proposed'
  const meeting = t.kind === 'meeting'
  const linkedToMeeting = meeting || t.kind === 'prep' || t.kind === 'followup'
  const hasConversation = !!t.source && ['gmail', 'google-chat'].includes(t.source.slug)

  if (editing) return <TaskEditor t={t} onDone={() => setEditing(false)} update={update} />

  return (
    <li data-task-id={t.id} className={`task${selected ? ' selected' : ''}${proposed ? ' proposed' : ''}${t.status === 'in_progress' ? ' working' : ''}${meeting ? ' meeting' : ''}${child ? ' child' : ''}${child && lastChild ? ' last' : ''}${childCount ? ' has-children' : ''}`}>
      {childCount > 0 && (
        <div className="toggle-cell">
          <button className="disclose task-toggle" aria-expanded={!collapsed} aria-label={`${collapsed ? 'Show' : 'Hide'} ${childSummary ?? 'subtasks'} for ${t.title}`} onClick={onToggle}>
            <span className={`chev${collapsed ? '' : ' open'}`}><Icon name="chevron" size={20} /></span>
          </button>
          <span className="child-count" title={childSummary} aria-hidden="true">({childCount})</span>
        </div>
      )}
      <div className="task-main" onClick={onSelect}>
        <button className="title as-text" onClick={(e) => { e.stopPropagation(); setEditing(true) }} title="Edit">
          {meeting && <span className="kind-icon" aria-label="Meeting"><Icon name="calendar" size={13} /></span>}
          {t.kind === 'prep' && <span className="kind-tag">Prep</span>}
          {t.kind === 'followup' && <span className="kind-tag">Follow-up</span>}
          {t.title}
        </button>
        <span className="meta small">
          {meeting && t.startsAt && <span className={t.endsAt && isOverdue(t.endsAt) ? 'muted' : ''}>{fmtRange(t.startsAt, t.endsAt)}</span>}
          {!meeting && t.dueAt && <span className={isOverdue(t.dueAt) ? 'alert' : ''}>{isOverdue(t.dueAt) ? 'overdue · ' : 'due '}{fmtWhen(t.dueAt)}</span>}
          {!child && (t.kind === 'prep' || t.kind === 'followup') && t.meetingTitle && <span className="badge">for {t.meetingTitle}</span>}
          {t.kind !== 'meeting' && !t.meetingTitle && t.regarding && <span className="badge regarding truncate" title={t.regarding.title}>re: {t.regarding.title}</span>}
          {t.source && <span className="badge">{t.source.label}</span>}
          {t.project && <span className="badge project">{t.project}</span>}
          {t.status === 'in_progress' && <span className="badge ok">in progress</span>}
          {t.priority > 0 && <span className="badge">{t.priority > 1 ? 'urgent' : 'high'}</span>}
          {t.checklist && t.checklist.length > 0 && (
            <button className="as-text badge-button" aria-expanded={checklistOpen} aria-label={`Checklist for ${t.title}`} onClick={(e) => { e.stopPropagation(); toggleChecklist() }}>
              <ChecklistItemBadge task={t} />
            </button>
          )}
        </span>
        {t.summary && <span className="small muted clamp2">{t.summary}</span>}
        {checklistOpen && t.checklist && (
          <div onClick={(e) => e.stopPropagation()}><Checklist task={t} docs={docs} onChanged={onChanged} /></div>
        )}
      </div>
      <div className="rail" aria-label={`Actions for ${t.title}`}>
        {proposed ? (
          <>
            <button className={`icon ok${hasConversation ? '' : ' primary'}`} aria-label={`Accept ${t.title}`} title="Accept" onClick={() => update({ status: 'open' })}><Icon name="check" size={14} /></button>
            <button className="icon" aria-label={`Dismiss ${t.title}`} title="Dismiss" onClick={() => update({ status: 'dropped' })}><Icon name="x" size={14} /></button>
          </>
        ) : (
          <button className={`icon ok${hasConversation ? '' : ' primary'}`} aria-label={`Mark ${t.title} complete`} title="Mark as complete" onClick={() => update({ status: 'done' })}><Icon name="check" size={14} /></button>
        )}
        {!meeting && <span className="menu-anchor">
          <button className="icon" aria-label={`Move ${t.title} to later`} aria-expanded={later} title="Move to later" onClick={() => setLater(!later)}><Icon name="clock" size={14} /></button>
          {later && (
            <span className="menu" role="menu">
              {laterOptions().map((o) => (
                <button role="menuitem" key={o.label} onClick={() => { setLater(false); void update({ dueAt: o.iso, ...(t.status === 'in_progress' ? { status: 'open' as const } : {}) }) }}>{o.label}</button>
              ))}
            </span>
          )}
        </span>}
        {sourceUrl && <a className="icon" href={sourceUrl} target="_blank" rel="noreferrer" aria-label={`Open ${t.title} in source app`} title="Open in source app"><Icon name="external" size={14} /></a>}
        {hasConversation && <button className="icon primary" aria-label={`Reply here about ${t.title}`} title="Reply here" onClick={() => onDisposition('reply')}><Icon name="reply" size={14} /></button>}
        {hasConversation && <button className="icon" aria-label={`Generate a response for ${t.title}`} title="Generate proposed response" onClick={() => onDisposition('generate')}><Icon name="sparkle" size={14} /></button>}
        {linkedToMeeting && <button className="icon" aria-label={`Add prep for ${t.meetingTitle ?? t.title}`} title="Add prep" onClick={() => onDisposition('prep')}><Icon name="prep" size={14} /></button>}
        {linkedToMeeting && <button className="icon" aria-label={`Add follow-up for ${t.meetingTitle ?? t.title}`} title="Add follow-up" onClick={() => onDisposition('followup')}><Icon name="followup" size={14} /></button>}
        {!proposed && !meeting && <button className="icon" aria-label={`Begin ${t.title}`} title="Begin task (Pomodoro)" onClick={() => onDisposition('begin')}><Icon name="play" size={14} /></button>}
        <button className="icon" aria-label={`Edit ${t.title}`} title="Edit" onClick={() => setEditing(true)}><Icon name="edit" size={14} /></button>
        <DeleteButton t={t} subtasks={childCount} onDelete={onDelete} />
      </div>
    </li>
  )
}

export function TaskEditor({ t, onDone, update }: { t: CommitmentView; onDone: () => void; update: (patch: UpdateCommitment) => Promise<unknown> }) {
  const [title, setTitle] = useState(t.title)
  const [summary, setSummary] = useState(t.summary ?? '')
  const [due, setDue] = useState(toLocalInput(t.dueAt))
  const [priority, setPriority] = useState(t.priority)
  const [projectId, setProjectId] = useState(t.projectId ?? '')
  const [projects, setProjects] = useState<ProjectView[] | null>(null)
  const ref = useRef<HTMLInputElement>(null)
  useEffect(() => { ref.current?.focus(); ref.current?.select() }, [])
  useEffect(() => { api.projects.list().then(setProjects, () => setProjects([])) }, [])

  async function save() {
    if (!title.trim()) return
    const projectPatch = (projectId || null) !== (t.projectId ?? null) ? { projectId: projectId || null } : {}
    await update({ title: title.trim(), summary: summary.trim() || null, dueAt: fromLocalInput(due), priority, ...projectPatch })
    onDone()
  }
  const keys = (e: KeyboardEvent) => {
    if (e.key === 'Escape') { e.preventDefault(); onDone() }
    if (e.key === 'Enter' && (e.target as HTMLElement).tagName === 'INPUT') { e.preventDefault(); void save() }
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void save() }
  }

  return (
    <li data-task-id={t.id} className="task editing" onKeyDown={keys}>
      <div className="task-main">
        <input ref={ref} aria-label="Title" value={title} onChange={(e) => setTitle(e.target.value)} />
        <textarea aria-label="Notes" placeholder="Notes" rows={2} value={summary} onChange={(e) => setSummary(e.target.value)} />
        <div className="row wrap">
          <label className="small muted">Due <input type="datetime-local" value={due} onChange={(e) => setDue(e.target.value)} /></label>
          {due && <button className="link small" onClick={() => setDue('')}>No date</button>}
          <label className="small muted">Priority{' '}
            <select value={priority} onChange={(e) => setPriority(Number(e.target.value))}>
              <option value={-1}>Low</option>
              <option value={0}>Normal</option>
              <option value={1}>High</option>
              <option value={2}>Urgent</option>
            </select>
          </label>
          <label className="small muted edit-project">Project{' '}
            <select aria-label="Project" value={projectId} onChange={(e) => setProjectId(e.target.value)} disabled={!projects}>
              <option value="">None</option>
              {(projects ?? []).filter((p) => p.definedBy === 'user').length > 0 && (
                <optgroup label="Your projects">
                  {(projects ?? []).filter((p) => p.definedBy === 'user').map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </optgroup>
              )}
              {(projects ?? []).filter((p) => p.definedBy === 'agent').length > 0 && (
                <optgroup label="Started by agents">
                  {(projects ?? []).filter((p) => p.definedBy === 'agent').map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </optgroup>
              )}
            </select>
          </label>
          {/* Cancel and Save stay together at the end of the line; the project list gives way first */}
          <span className="row edit-actions">
            <button onClick={onDone}>Cancel</button>
            <button className="primary" onClick={() => void save()} disabled={!title.trim()}>Save</button>
          </span>
        </div>
        <span className="muted small">Enter saves · Esc cancels</span>
      </div>
    </li>
  )
}

/**
 * Trash button with an inline confirmation. A meeting takes its prep and follow-ups with it, and
 * stays deleted: calendar sync will not bring it back.
 */
export function DeleteButton({ t, subtasks, onDelete }: { t: CommitmentView; subtasks: number; onDelete: () => Promise<void> }) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const { prefs } = usePreferences()
  // Settings › Confirm before deleting, off: delete on the first click
  const click = () => {
    if (prefs.confirmDelete) return setOpen(!open)
    if (busy) return
    setBusy(true)
    void onDelete().finally(() => setBusy(false))
  }
  const meeting = t.kind === 'meeting'
  const what = meeting
    ? subtasks > 0 ? `this meeting and its ${subtasks} subtask${subtasks > 1 ? 's' : ''}` : 'this meeting'
    : 'this task'
  return (
    <span className="menu-anchor">
      <button className="icon danger" aria-label={`Delete ${t.title}`} aria-expanded={prefs.confirmDelete ? open : undefined} disabled={busy && !prefs.confirmDelete} title="Delete" onClick={click}><Icon name="trash" size={14} /></button>
      {open && (
        <span className="menu confirm-delete" role="dialog" aria-label={`Delete ${t.title}?`}>
          <span className="small">Delete {what}?{meeting ? ' It will not come back from your calendar.' : ''}</span>
          <span className="row">
            <button onClick={() => setOpen(false)}>Cancel</button>
            <button className="danger-outline" disabled={busy} onClick={() => { setBusy(true); void onDelete().finally(() => { setBusy(false); setOpen(false) }) }}>Delete</button>
          </span>
        </span>
      )}
    </span>
  )
}

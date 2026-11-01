import { useEffect, useMemo, useRef, useState, type DragEvent, type FormEvent, type KeyboardEvent } from 'react'
import type { CommitmentView, TodoGroup, TodoItem, TodoView, UpdateCommitment } from '@weftotum/schema'
import { assignGroupColors, groupColorVar } from '@weftotum/ui-core'
import { api } from '../../api'
import { Icon } from '../Icon'
import { DeleteButton, TaskEditor } from '../TaskList'
import type { SourceFilter } from '../SourcesPanel'
import { fmtWhen } from '../time'
import { addDays, fmt, sameDay, startOfDay, weekday } from '../zone'
import { QuickDue } from './QuickDue'
import { UndoToast, doneLabel } from './TodoActions'
import { DROP_GROUPS, dueForGroup, pushDays } from './reschedule'

export const VERB_LABEL: Record<TodoItem['verb'], string> = { read: 'Read', reply: 'Reply', do: 'Do', prepare: 'Prepare', attend: 'Attend', nudge: 'Nudge' }
const GROUP_LABEL = { now: 'Now', today: 'Today', tomorrow: 'Tomorrow', week: 'This Week', upcoming: 'Upcoming', later: 'Later', waiting: 'Waiting' } as const
/** Sunday to Wednesday the week group is the rest of this week; Thursday to Saturday it runs through next week */
const weekGroup = (now = new Date()) => {
  const wd = weekday(now)
  const thisWeek = wd <= 3
  return { label: thisWeek ? 'This Week' : 'Next Week', end: addDays(now, 6 - wd + (thisWeek ? 0 : 7)) }
}
const groupLabel = (key: keyof typeof GROUP_LABEL) => (key === 'week' ? weekGroup().label : GROUP_LABEL[key])
/** Today and Tomorrow show their date; the week group shows when it ends; Later says it's undated */
const groupNote = (key: keyof typeof GROUP_LABEL): string | null => {
  const day = (d: Date) => fmt(d, { weekday: 'short', month: 'short', day: 'numeric' })
  if (key === 'today') return day(new Date())
  if (key === 'tomorrow') return day(addDays(new Date(), 1))
  if (key === 'week') return `through ${day(weekGroup().end)}`
  if (key === 'later') return 'no date'
  return null
}

/** The rows in list order (Waiting last), the way ↑/↓ and auto-advance walk them */
export const flatItems = (view: TodoView | null, filter: SourceFilter = null): TodoItem[] =>
  (view?.groups ?? []).flatMap((g) => g.items).filter((i) => matchesFilter(i, filter))

/** A source picked in the left column: items from its messages or its tasks */
export function matchesFilter(i: TodoItem, f: SourceFilter): boolean {
  if (!f) return true
  return (!!i.refs.messageId && f.messageIds.includes(i.refs.messageId)) || (!!i.refs.taskId && f.taskIds.includes(i.refs.taskId)) || (i.refs.prepTaskIds ?? []).some((t) => f.taskIds.includes(t))
}

const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
const matchesQuery = (i: TodoItem, terms: string[]) => { const h = fold(`${i.title} ${i.why.join(' ')} ${VERB_LABEL[i.verb]}`); return terms.every((t) => h.includes(t)) }

/** "Cleared 12 today · median wait 2h" */
function catchUpLine(f: TodoView['finished']): string | null {
  if (!f.clearedToday) return null
  const m = f.medianWaitTodayMinutes
  const wait = m === null ? '' : ` · median wait ${m < 60 ? `${m} min` : `${Math.round(m / 60)}h`}`
  return `Cleared ${f.clearedToday} today${wait}`
}

/**
 * Center column: the prioritized to-do list, and nothing else. Every row starts with a verb (Read,
 * Reply, Do, Prepare, Attend, Nudge). Emails and messages appear only as the task they ask of you.
 * Groups: Now · Today · Later, with Waiting (what others owe you) folded away at the bottom.
 */
export function TodoList(p: {
  view: TodoView | null
  tasks: CommitmentView[]
  completed: CommitmentView[]
  filter: SourceFilter
  onClearFilter: () => void
  selectedId: string | null
  onSelect: (i: TodoItem) => void
  /** The row's check: the item's main disposition (done reading, done) */
  onQuickDone: (i: TodoItem) => void
  /** Adds a typed task (on a board, it joins the board) */
  onAdd: (title: string) => Promise<void>
  onChanged: () => void
  error?: string | null
}) {
  const [title, setTitle] = useState('')
  const [addError, setAddError] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [waitingOpen, setWaitingOpen] = useState(false)
  const [showDone, setShowDone] = useState(false)
  // Drag a task onto a group to give it that group's due date
  const [dragId, setDragId] = useState<string | null>(null)
  const [overGroup, setOverGroup] = useState<TodoGroup | null>(null)
  const [moved, setMoved] = useState<{ text: string; taskId: string; prev: string | null } | null>(null)
  useEffect(() => { if (!moved) return; const t = setTimeout(() => setMoved(null), 6000); return () => clearTimeout(t) }, [moved])
  const [editId, setEditId] = useState<string | null>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const terms = query.trim() ? fold(query).split(/\s+/).filter(Boolean) : []

  // A stable colour per account group, the same on every row from it
  const slots = useMemo(() => assignGroupColors([...new Set((p.view?.groups ?? []).flatMap((g) => g.items).map((i) => i.groupKey ?? 'none'))].sort()), [p.view])
  const groups = (p.view?.groups ?? []).map((g) => ({ ...g, items: g.items.filter((i) => matchesFilter(i, p.filter) && matchesQuery(i, terms)) }))
  const visible = groups.flatMap((g) => (g.key === 'waiting' && !waitingOpen ? [] : g.items))
  const finished = p.view?.finished
  const inboxDone = !!finished && finished.inboxFinished && !p.filter && !terms.length
  const nothing = !!p.view && visible.length === 0 && groups.every((g) => g.items.length === 0)
  const taskById = useMemo(() => new Map(p.tasks.map((t) => [t.id, t])), [p.tasks])

  // Keep the selected row in view
  useEffect(() => {
    if (!p.selectedId) return
    listRef.current?.querySelector<HTMLElement>(`[data-todo-id="${CSS.escape(p.selectedId)}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [p.selectedId])

  const keys = (e: KeyboardEvent) => {
    const el = e.target as HTMLElement
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) return
    const idx = visible.findIndex((i) => i.id === p.selectedId)
    const go = (n: number) => { const next = visible[Math.max(0, Math.min(visible.length - 1, n))]; if (next) { e.preventDefault(); p.onSelect(next) } }
    if (e.key === 'ArrowDown' || e.key === 'j') go(idx < 0 ? 0 : idx + 1)
    else if (e.key === 'ArrowUp' || e.key === 'k') go(idx < 0 ? 0 : idx - 1)
    else if (e.key === 'Enter' && idx >= 0) { e.preventDefault(); p.onSelect(visible[idx]!) }
    // T: tomorrow · W: a week later (the keyboard way to drag)
    else if ((e.key === 't' || e.key === 'w') && idx >= 0 && !e.metaKey && !e.ctrlKey && !e.altKey) {
      const task = movableTask(visible[idx]!)
      if (!task) return
      e.preventDefault()
      void reschedule(task, e.key === 't' ? dueForGroup('tomorrow', task.dueAt) : pushDays(task.dueAt, 7), e.key === 't' ? 'Tomorrow' : 'a week later')
    }
  }

  /** Only your tasks move by date; meetings and threads don't */
  function movableTask(i: TodoItem): CommitmentView | null {
    const task = i.refs.taskId ? taskById.get(i.refs.taskId) : undefined
    return task && (i.verb === 'do' || i.verb === 'prepare' || i.verb === 'nudge') ? task : null
  }
  async function reschedule(task: CommitmentView, dueAt: string | null, where: string) {
    const prev = task.dueAt ?? null
    if (dueAt === prev) return
    await api.commitments.update(task.id, { dueAt })
    setMoved({ taskId: task.id, prev, text: dueAt ? `Moved to ${where} · ${fmtWhen(dueAt)}` : 'Moved to Later · no date' })
    p.onChanged()
  }
  async function undoMove() {
    if (!moved) return
    const m = moved
    setMoved(null)
    await api.commitments.update(m.taskId, { dueAt: m.prev })
    p.onChanged()
  }
  const dropOn = (g: TodoGroup) => {
    const item = visible.find((i) => i.id === dragId) ?? groups.flatMap((x) => x.items).find((i) => i.id === dragId)
    const task = item ? movableTask(item) : null
    setDragId(null); setOverGroup(null)
    if (task) void reschedule(task, dueForGroup(g, task.dueAt), groupLabel(g as keyof typeof GROUP_LABEL))
  }
  const dropProps = (g: TodoGroup) => (DROP_GROUPS.includes(g) && dragId ? {
    onDragOver: (e: DragEvent) => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; if (overGroup !== g) setOverGroup(g) },
    onDragLeave: (e: DragEvent) => { if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node)) setOverGroup((o) => (o === g ? null : o)) },
    onDrop: (e: DragEvent) => { e.preventDefault(); dropOn(g) },
  } : {})

  async function add(e: FormEvent) {
    e.preventDefault()
    if (!title.trim()) return
    setAddError(null)
    try { await p.onAdd(title.trim()); setTitle('') } catch (err) { setAddError(err instanceof Error ? err.message : String(err)) }
  }
  const update = (id: string, patch: UpdateCommitment) => api.commitments.update(id, patch).then(p.onChanged)
  // The last week of finished things, newest first, by day: a mistaken Done is easy to find and undo
  const weekAgo = startOfDay(addDays(new Date(), -6)).getTime()
  const recent = p.completed
    .filter((t) => t.completedAt && Date.parse(t.completedAt) >= weekAgo)
    .sort((a, b) => Date.parse(b.completedAt!) - Date.parse(a.completedAt!))
  const doneDay = (iso: string) => {
    const d = new Date(iso), now = new Date()
    return sameDay(d, now) ? 'Today' : sameDay(d, addDays(now, -1)) ? 'Yesterday' : fmt(d, { weekday: 'long', month: 'short', day: 'numeric' })
  }

  return (
    <section className="panel center" aria-labelledby="todo-heading">
      <header className="panel-head">
        <h2 id="todo-heading">To do</h2>
        {p.filter && (
          <span className="chip">
            From {p.filter.label}
            <button aria-label={`Clear filter ${p.filter.label}`} onClick={p.onClearFilter}><Icon name="x" size={12} /></button>
          </span>
        )}
        <div className={`task-filter${terms.length ? ' active' : ''}`} role="search">
          <Icon name="search" size={14} />
          <input type="search" aria-label="Filter to-do list" placeholder="Filter" value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape') { setQuery(''); e.currentTarget.blur() } }} />
          {query && <button className="icon" aria-label="Clear to-do filter" onClick={() => setQuery('')}><Icon name="x" size={12} /></button>}
        </div>
      </header>
      <div className="panel-body todo" ref={listRef} onKeyDown={keys} tabIndex={-1}>
        <form onSubmit={add} className="row add">
          <input aria-label="New commitment" placeholder="What needs doing? Add “due by Friday 3pm” to set a date" value={title} onChange={(e) => setTitle(e.target.value)} />
          <button className="primary" type="submit">Add</button>
        </form>
        {(addError || p.error) && <p className="muted alert" role="alert">{addError ?? p.error}</p>}
        {!p.view && !p.error && <p className="muted">Loading…</p>}

        {inboxDone && !nothing && (
          <div className="todo-finished" role="status">
            <span className="strong">Your inbox is finished. Every reply is sent. Now you can relax.</span>
            {catchUpLine(finished!) && <span className="muted small">{catchUpLine(finished!)}</span>}
          </div>
        )}
        {nothing && (
          <div className="todo-finished all" role="status">
            {terms.length || p.filter
              ? <span className="muted">Nothing matches{p.filter ? ` from ${p.filter.label}` : ''}.</span>
              : <>
                  <span className="strong">Your inbox is finished. Every reply is sent. Now you can relax.</span>
                  {finished && catchUpLine(finished) && <span className="muted small">{catchUpLine(finished)}</span>}
                </>}
          </div>
        )}

        {/* While dragging, every place a task can go, floating over the list so nothing below moves */}
        {dragId && (
          <div className="drop-bar-anchor">
            <div className="drop-bar" role="list" aria-label="Move to">
              {DROP_GROUPS.map((key) => (
                <div key={key} role="listitem" data-drop={key} className={`drop-target${overGroup === key ? ' drop-over' : ''}`} {...dropProps(key)}>
                  {groupLabel(key as keyof typeof GROUP_LABEL)}
                </div>
              ))}
            </div>
          </div>
        )}

        {groups.map((g) => {
          if (g.items.length === 0) return null
          if (g.key === 'waiting') {
            return (
              <div key={g.key} className="todo-group waiting">
                <button className="section-toggle" aria-expanded={waitingOpen} onClick={() => setWaitingOpen(!waitingOpen)}>
                  {waitingOpen ? '▾' : '▸'} Waiting <span className="pill small">{g.items.length}</span>
                </button>
                {waitingOpen && <ul className="todo-rows">{g.items.map(row)}</ul>}
              </div>
            )
          }
          return (
            <div key={g.key} className={`todo-group ${g.key}${dragId && DROP_GROUPS.includes(g.key) ? ' droppable' : ''}${overGroup === g.key ? ' drop-over' : ''}`} {...dropProps(g.key)}>
              {/* Today and Tomorrow carry their dates, so it's plain the list is current */}
              <h3 className="todo-head">{groupLabel(g.key)}{groupNote(g.key) && <span className="todo-date"> · {groupNote(g.key)}</span>} <span className="muted small">· {g.items.length}</span></h3>
              <ul className="todo-rows">{g.items.map(row)}</ul>
            </div>
          )
        })}
        {moved && <UndoToast text={moved.text} onUndo={() => void undoMove()} onClose={() => setMoved(null)} />}

        <div className="completed">
          <button className="section-toggle" aria-expanded={showDone} onClick={() => setShowDone(!showDone)}>
            {showDone ? '▾' : '▸'} Recently completed <span className="pill small">{recent.length}</span>
          </button>
          {showDone && (
            <ul className="tasks done">
              {recent.map((t, n) => [
                (n === 0 || doneDay(t.completedAt!) !== doneDay(recent[n - 1]!.completedAt!)) && <li key={`day-${t.id}`} className="done-day">{doneDay(t.completedAt!)}</li>,
                <li key={t.id} data-task-id={t.id} className="task done">
                  <div className="task-main"><span className="title">{t.title}</span><span className="muted small">Completed {fmtWhen(t.completedAt)}</span></div>
                  <div className="rail">
                    <button className="icon" aria-label={`Uncomplete ${t.title}`} title="Uncomplete" onClick={() => void update(t.id, { status: 'open' })}><Icon name="undo" size={14} /></button>
                  </div>
                </li>,
              ])}
              {recent.length === 0 && <li className="muted small">Nothing completed in the last week.</li>}
            </ul>
          )}
        </div>
      </div>
    </section>
  )

  function row(i: TodoItem) {
    const task = i.refs.taskId ? taskById.get(i.refs.taskId) : undefined
    const editable = !!task && (i.verb === 'do' || i.verb === 'prepare' || i.verb === 'nudge')
    if (editable && editId === i.id) return <TaskEditor key={i.id} t={task!} onDone={() => setEditId(null)} update={(patch) => update(task!.id, patch)} />
    const selected = p.selectedId === i.id
    const when = i.verb === 'attend' ? fmtWhen(i.at) : i.due ? fmtWhen(i.due) : null
    const overdue = !!i.due && i.verb !== 'attend' && new Date(i.due).getTime() < Date.now()
    // The time line already says overdue; don't repeat it as a reason chip
    // Every task can be finished from its row, suggestions included (finishing one accepts it)
    const quick = doneLabel(i)
    const movable = !!movableTask(i)
    return (
      <li key={i.id} data-todo-id={i.id} className={`todo-row${selected ? ' selected' : ''}${i.suggested ? ' suggested' : ''}${dragId === i.id ? ' dragging' : ''}`}
        style={{ ['--g' as string]: groupColorVar(slots.get(i.groupKey ?? 'none')) }}>
        {/* The grip is what drags (the row itself stays a plain click); rows that can't move keep the space */}
        {movable
          ? <span className="todo-grip" draggable title="Drag to another day (or press T or W)" aria-hidden="true" data-testid="todo-grip"
              onDragStart={(e) => {
                const li = e.currentTarget.closest('li')!
                const r = li.getBoundingClientRect()
                e.dataTransfer.setDragImage(li, e.clientX - r.left, e.clientY - r.top)
                e.dataTransfer.setData('text/plain', i.title)
                e.dataTransfer.effectAllowed = 'move'
                setTimeout(() => setDragId(i.id), 0) /* changing the page during dragstart can cancel the drag in Chrome */
              }}
              onDragEnd={() => { setDragId(null); setOverGroup(null) }}>
              <Icon name="grip" size={14} />
            </span>
          : <span className="todo-grip none" aria-hidden="true" />}
        <button className="todo-main as-text" aria-current={selected ? 'true' : undefined} onClick={() => p.onSelect(i)}>
          <span className={`verb-tag verb-${i.verb}`}>{VERB_LABEL[i.verb]}</span>
          <span className="todo-title">{i.title}</span>
          <span className="todo-meta small">
            {when && <span className={overdue ? 'alert' : 'muted'}>{overdue ? `overdue · ${when}` : when}</span>}
            {i.why.filter((w) => !(overdue && /^Overdue\b/.test(w))).map((w) => <span key={w} className="why">{w}</span>)}
          </span>
        </button>
        <span className="todo-rail" aria-label={`Actions for ${i.title}`}>
          {/* No due date yet: one click to give it one */}
          {editable && !task!.dueAt && <QuickDue taskId={task!.id} title={task!.title} onSet={p.onChanged} />}
          {quick && <button className={`icon${quick === 'Not attending' ? '' : ' ok'}`} aria-label={`${quick}: ${i.title}`} title={quick} onClick={() => p.onQuickDone(i)}><Icon name={quick === 'Not attending' ? 'x' : 'check'} size={14} /></button>}
          {editable && <button className="icon" aria-label={`Edit ${task!.title}`} title="Edit" onClick={() => setEditId(i.id)}><Icon name="edit" size={14} /></button>}
          {task && i.verb !== 'attend' && <DeleteButton t={task} subtasks={0} onDelete={async () => { await api.commitments.remove(task.id); p.onChanged() }} />}
        </span>
      </li>
    )
  }
}

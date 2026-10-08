import { useEffect, useRef, useState } from 'react'
import type { CommitmentView, Conversation, SourceGrouping, TargetGroup, TaskContext } from '@weftotum/schema'
import { ApiError } from '@weftotum/ui-core'
import { api } from '../api'
import { Icon } from './Icon'
import { GROUPINGS, Segmented } from './Segmented'
import { fmtRange, fmtWhen, fromLocalInput, laterOptions } from './time'
import { parts as zparts, zonedTime } from './zone'
import { MessageTriageMenu, TagChips } from './TriageControls'

export type WorkspaceMode = 'task' | SourceGrouping
export type Pomodoro = { taskId: string; phase: 'focus' | 'break'; endsAt: number; paused: number | null }

const errText = (e: unknown) => {
  if (e instanceof ApiError) {
    const body = e.message.replace(/^API \d+: /, '')
    try { return (JSON.parse(body) as { error?: string }).error ?? body } catch { return body }
  }
  return e instanceof Error ? e.message : String(e)
}

/**
 * Right column. Task mode shows the selected task's target (who it is for, where it goes), its
 * source conversation, and a composer to reply in place. Grouped modes list open tasks by where
 * they are headed: by system, by person, or by project.
 */
export function Workspace(p: {
  mode: WorkspaceMode
  onMode: (m: WorkspaceMode) => void
  taskId: string | null
  messageId: string | null
  onSelectTask: (id: string) => void
  tasks: CommitmentView[]
  intent: { kind: 'reply' | 'generate' | 'addTask'; nonce: number } | null
  pomodoro: Pomodoro | null
  onPomodoro: (p: Pomodoro | null) => void
  version: number
  onChanged: () => void
}) {
  return (
    <section className="panel" aria-labelledby="workspace-heading">
      <header className="panel-head">
        <h2 id="workspace-heading">Workspace</h2>
        <Segmented label="Workspace view" value={p.mode} options={[{ value: 'task' as const, label: 'Task' }, ...GROUPINGS]} onChange={p.onMode} />
      </header>
      <div className="panel-body">
        {p.mode === 'task' ? <TaskView {...p} /> : <Targets grouping={p.mode} tasks={p.tasks} onSelectTask={p.onSelectTask} version={p.version} />}
      </div>
    </section>
  )
}

function Targets({ grouping, tasks, onSelectTask, version }: { grouping: SourceGrouping; tasks: CommitmentView[]; onSelectTask: (id: string) => void; version: number }) {
  const [groups, setGroups] = useState<TargetGroup[] | null>(null)
  useEffect(() => { setGroups(null); api.workspace.targets(grouping).then(setGroups, () => setGroups([])) }, [grouping, version])
  const byId = new Map(tasks.map((t) => [t.id, t]))
  if (!groups) return <p className="muted">Loading…</p>
  if (groups.length === 0) return <p className="muted">No open tasks.</p>
  return (
    <ul className="groups">
      {groups.map((g) => (
        <li key={g.key} className="group">
          <div className="group-head static">
            <span className="group-name"><span className="truncate">{g.label}</span>{g.sublabel && <span className="muted small truncate">{g.sublabel}</span>}</span>
            <span className="pill small">{g.taskIds.length}</span>
          </div>
          <ul className="messages">
            {g.taskIds.map((id) => byId.get(id)).filter((t): t is CommitmentView => !!t).map((t) => (
              <li key={t.id}>
                <button className="message" onClick={() => onSelectTask(t.id)}>
                  <span className="truncate strong">{t.title}</span>
                  <span className="muted small">{t.dueAt ? `due ${fmtWhen(t.dueAt)}` : 'no date'} · {t.status.replace('_', ' ')}</span>
                </button>
              </li>
            ))}
          </ul>
        </li>
      ))}
    </ul>
  )
}

function TaskView(p: Parameters<typeof Workspace>[0]) {
  const [ctx, setCtx] = useState<TaskContext | null>(null)
  const [activeMessage, setActiveMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    setCtx(null); setError(null)
    if (!p.taskId) { setActiveMessage(p.messageId); return }
    api.workspace.task(p.taskId).then((c) => { setCtx(c); setActiveMessage(c.messages[0]?.id ?? null) }, (e) => setError(errText(e)))
  }, [p.taskId, p.messageId, p.version])

  if (!p.taskId && !p.messageId) {
    return <p className="muted empty">Select a task to see who it is for and where it came from, or pick a message under Sources to read and reply.</p>
  }
  if (error) return <p className="muted alert" role="alert">{error}</p>
  if (p.taskId && !ctx) return <p className="muted">Loading…</p>

  return (
    <div className="stack">
      {ctx && (
        <div className="card target">
          <div className="strong">{ctx.task.title}</div>
          <div className="small muted">
            {ctx.task.status.replace('_', ' ')}{ctx.task.dueAt ? ` · due ${fmtWhen(ctx.task.dueAt)}` : ''}{ctx.task.completedAt ? ` · completed ${fmtWhen(ctx.task.completedAt)}` : ''}
          </div>
          <dl className="facts">
            {ctx.owedTo && <><dt>For</dt><dd>{ctx.owedTo.name}{ctx.owedTo.email && <span className="muted"> · {ctx.owedTo.email}</span>}</dd></>}
            {ctx.waitingOn && <><dt>Waiting on</dt><dd>{ctx.waitingOn.name}{ctx.waitingOn.email && <span className="muted"> · {ctx.waitingOn.email}</span>}</dd></>}
            {ctx.project && <><dt>Project</dt><dd>{ctx.project.name}</dd></>}
            {ctx.messages[0] && <><dt>Via</dt><dd>{ctx.messages[0].system.label}</dd></>}
            {!ctx.messages.length && !ctx.meeting && <><dt>Source</dt><dd>Added by you</dd></>}
          </dl>
          {ctx.task.summary && <p className="small">{ctx.task.summary}</p>}
          {ctx.evidence && <blockquote className="small">“{ctx.evidence}”</blockquote>}
          {p.pomodoro?.taskId === ctx.task.id && <PomodoroTimer value={p.pomodoro} onChange={p.onPomodoro} />}
          {ctx.meeting && <MeetingCard ctx={ctx} onSelectTask={p.onSelectTask} onChanged={p.onChanged} />}
          {ctx.messages.length > 1 && (
            <div className="row wrap small">
              {ctx.messages.map((m) => <button key={m.id} className={activeMessage === m.id ? 'primary' : ''} onClick={() => setActiveMessage(m.id)}>{m.title}</button>)}
            </div>
          )}
        </div>
      )}
      {activeMessage && <ConversationView messageId={activeMessage} taskId={p.taskId} intent={p.intent} onSent={p.onChanged} onSelectTask={p.onSelectTask} meta={ctx?.messages.find((m) => m.id === activeMessage)} />}
    </div>
  )
}

function MeetingCard({ ctx, onSelectTask, onChanged }: { ctx: TaskContext; onSelectTask: (id: string) => void; onChanged: () => void }) {
  const m = ctx.meeting!
  const [busy, setBusy] = useState(false)
  const [notesOpen, setNotesOpen] = useState(false)
  const [notes, setNotes] = useState('')
  const [notesState, setNotesState] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)
  const fromNotes = async () => {
    setBusy(true); setNotesState(null)
    try {
      const r = await api.workspace.followupsFromNotes(ctx.task.id, notes)
      setNotesState({ kind: 'ok', text: r.created.length ? `Proposed ${r.created.length} follow-up${r.created.length > 1 ? 's' : ''}.` : 'No follow-ups found in those notes.' })
      if (r.created.length) { setNotes(''); setNotesOpen(false) }
      onChanged()
    } catch (e) {
      setNotesState({ kind: 'err', text: errText(e) })
    } finally { setBusy(false) }
  }
  const add = async (kind: 'prep' | 'followup') => {
    setBusy(true)
    try { const t = await api.workspace.addLinked(ctx.task.id, kind); onChanged(); onSelectTask(t.id) } finally { setBusy(false) }
  }
  const item = (t: CommitmentView) => (
    <li key={t.id}>
      <button className={`message${t.id === ctx.task.id ? ' selected' : ''}`} onClick={() => onSelectTask(t.id)}>
        <span className={`truncate${t.status === 'done' ? ' done-text' : ''}`}>{t.title}</span>
        <span className="muted small">{t.status === 'done' ? `done ${fmtWhen(t.completedAt)}` : t.dueAt ? `due ${fmtWhen(t.dueAt)}` : t.status}</span>
      </button>
    </li>
  )
  return (
    <div className="meeting-card">
      <div className="row between">
        <span className="small strong"><Icon name="calendar" size={13} /> {fmtRange(m.start, m.end)}</span>
        {m.cancelled && <span className="pill err small">cancelled</span>}
      </div>
      {m.taskId && m.taskId !== ctx.task.id && <button className="link small" onClick={() => onSelectTask(m.taskId!)}>{m.title}</button>}
      <div className="small muted">{m.calendar}{m.attendees > 1 ? ` · ${m.attendees} people` : ''}{m.location ? ` · ${m.location}` : ''}{m.response === 'needsAction' ? ' · not yet answered' : ''}</div>
      <div className="row wrap">
        {m.meetUrl && <a className="small" href={m.meetUrl} target="_blank" rel="noreferrer"><Icon name="video" size={13} /> Join</a>}
        {m.url && <a className="small" href={m.url} target="_blank" rel="noreferrer">Open in Google Calendar</a>}
      </div>
      <div className="linked">
        <div className="row between"><span className="section-label">Prep</span><button className="small" disabled={busy} onClick={() => void add('prep')}>Add prep</button></div>
        <ul className="messages flush">{ctx.prep.map(item)}{ctx.prep.length === 0 && <li className="muted small">None yet.</li>}</ul>
        <div className="row between"><span className="section-label">Follow-ups</span><button className="small" disabled={busy} onClick={() => void add('followup')}>Add follow-up</button></div>
        <ul className="messages flush">{ctx.followups.map(item)}{ctx.followups.length === 0 && <li className="muted small">None yet.</li>}</ul>
        <button className="small" aria-expanded={notesOpen} onClick={() => setNotesOpen(!notesOpen)}>Follow-ups from notes</button>
        {notesOpen && (
          <div className="stack notes">
            <label className="small muted" htmlFor="meeting-notes">Paste the transcript or notes, or tell me what follow-ups to create</label>
            <textarea id="meeting-notes" rows={6} value={notes} onChange={(e) => setNotes(e.target.value)} disabled={busy} />
            <div className="row">
              <span className="spacer" />
              <button onClick={() => setNotesOpen(false)} disabled={busy}>Cancel</button>
              <button className="primary" onClick={() => void fromNotes()} disabled={busy || !notes.trim()}>{busy ? 'Reading…' : 'Create follow-ups'}</button>
            </div>
          </div>
        )}
        {notesState && <p className={`small${notesState.kind === 'err' ? ' alert' : ' notice'}`} role={notesState.kind === 'err' ? 'alert' : 'status'}>{notesState.text}</p>}
      </div>
    </div>
  )
}

/**
 * Tasks attached to a message, plus "Add follow-up task" (title and when) and "Find tasks in this
 * thread" (the extractor re-reads the whole thread and proposes what it missed).
 */
function MessageTasks({ messageId, title, openForm, currentTaskId, onSelectTask, onChanged }: { messageId: string; title: string; openForm: number; currentTaskId: string | null; onSelectTask: (id: string) => void; onChanged: () => void }) {
  const [tasks, setTasks] = useState<CommitmentView[]>([])
  const [form, setForm] = useState(false)
  const [name, setName] = useState('')
  const [when, setWhen] = useState<string>('')
  const [custom, setCustom] = useState('')
  const [busy, setBusy] = useState<'add' | 'find' | null>(null)
  const [note, setNote] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)
  const titleRef = useRef<HTMLInputElement>(null)
  const formRef = useRef<HTMLDivElement>(null)

  const load = () => api.workspace.messageTasks(messageId).then(setTasks, () => setTasks([]))
  useEffect(() => { setForm(false); setNote(null); void load() }, [messageId])
  useEffect(() => { if (openForm) open() }, [openForm])

  const choices = [
    { key: 'today', label: 'Later today', iso: () => { const p = zparts(new Date()); return zonedTime(p.y, p.m, p.d, Math.max(p.h + 2, 17)).toISOString() } },
    ...laterOptions().filter((o) => o.label !== 'In 3 hours').map((o) => ({ key: o.label, label: o.label, iso: () => o.iso })),
    { key: 'none', label: 'No date', iso: () => null as string | null },
  ]
  function open() {
    setName(`Follow up: ${title}`); setWhen('Tomorrow morning'); setCustom(''); setNote(null); setForm(true)
    // The conversation opens scrolled to its newest message; bring the form into view instead
    setTimeout(() => {
      formRef.current?.scrollIntoView({ block: 'nearest' })
      titleRef.current?.focus({ preventScroll: true })
      titleRef.current?.select()
    }, 50)
  }
  async function add() {
    setBusy('add'); setNote(null)
    try {
      const dueAt = custom ? fromLocalInput(custom) : (choices.find((c) => c.key === when)?.iso() ?? null)
      const t = await api.workspace.addMessageTask(messageId, { title: name.trim(), dueAt })
      setForm(false); await load(); onChanged()
      setNote({ kind: 'ok', text: `Added “${t.title}”${t.dueAt ? `, due ${fmtWhen(t.dueAt)}` : ''}.` })
    } catch (e) { setNote({ kind: 'err', text: errText(e) }) } finally { setBusy(null) }
  }
  async function find() {
    setBusy('find'); setNote(null)
    try {
      const r = await api.workspace.findTasks(messageId)
      await load(); onChanged()
      setNote({ kind: 'ok', text: r.created.length ? `Proposed ${r.created.length} task${r.created.length > 1 ? 's' : ''}. Accept or dismiss them in the task list.` : 'No new tasks found in this thread.' })
    } catch (e) { setNote({ kind: 'err', text: errText(e) }) } finally { setBusy(null) }
  }

  return (
    <div className="message-tasks">
      <div className="row wrap">
        <span className="section-label">Tasks from this message{tasks.length ? ` · ${tasks.length}` : ''}</span>
        <span className="spacer" />
        <button onClick={open} disabled={busy !== null}><Icon name="tasks" size={13} /> Add follow-up task</button>
        <button onClick={() => void find()} disabled={busy !== null}><Icon name="sparkle" size={13} /> {busy === 'find' ? 'Reading…' : 'Find tasks in this thread'}</button>
      </div>
      {tasks.length > 0 && (
        <ul className="messages flush">
          {tasks.map((t) => (
            <li key={t.id}>
              <button className={`message${t.id === currentTaskId ? ' selected' : ''}`} onClick={() => onSelectTask(t.id)}>
                <span className={`truncate${t.status === 'done' ? ' done-text' : ''}`}>{t.status === 'proposed' ? 'Proposed: ' : ''}{t.title}</span>
                <span className="muted small">{t.status === 'done' ? `done ${fmtWhen(t.completedAt)}` : t.dueAt ? `due ${fmtWhen(t.dueAt)}` : 'no date'}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {form && (
        <div ref={formRef} className="card add-task-form" role="group" aria-label="Add follow-up task" onKeyDown={(e) => { if (e.key === 'Escape') setForm(false); if (e.key === 'Enter' && (e.target as HTMLElement).tagName === 'INPUT' && name.trim()) void add() }}>
          <input ref={titleRef} aria-label="Follow-up title" value={name} onChange={(e) => setName(e.target.value)} />
          <div className="segmented" role="radiogroup" aria-label="When">
            {choices.map((c) => (
              <button key={c.key} role="radio" aria-checked={!custom && when === c.key} className={!custom && when === c.key ? 'on' : ''} onClick={() => { setWhen(c.key); setCustom('') }}>{c.label}</button>
            ))}
          </div>
          <label className="small muted">Or pick a time <input type="datetime-local" value={custom} onChange={(e) => setCustom(e.target.value)} /></label>
          <div className="row">
            <span className="spacer" />
            <button onClick={() => setForm(false)}>Cancel</button>
            <button className="primary" disabled={!name.trim() || busy !== null} onClick={() => void add()}>{busy === 'add' ? 'Adding…' : 'Add task'}</button>
          </div>
        </div>
      )}
      {note && <p className={`small ${note.kind === 'err' ? 'alert' : 'notice'}`} role={note.kind === 'err' ? 'alert' : 'status'}>{note.text}</p>}
    </div>
  )
}

function ConversationView({ messageId, taskId, intent, onSent, onSelectTask, meta }: { messageId: string; taskId: string | null; intent: { kind: 'reply' | 'generate' | 'addTask'; nonce: number } | null; onSent: () => void; onSelectTask: (id: string) => void; meta?: TaskContext['messages'][number] | undefined }) {
  const [conv, setConv] = useState<Conversation | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [body, setBody] = useState('')
  const [state, setState] = useState<'idle' | 'drafting' | 'confirm' | 'sending'>('idle')
  const [notice, setNotice] = useState<string | null>(null)
  const box = useRef<HTMLTextAreaElement>(null)
  const end = useRef<HTMLDivElement>(null)

  const load = () => api.workspace.conversation(messageId).then((c) => { setConv(c); setError(null) }, (e) => setError(errText(e)))
  useEffect(() => { setConv(null); setBody(''); setState('idle'); setNotice(null); void load() }, [messageId])
  // Scroll only the workspace column to the newest message, never the page
  useEffect(() => {
    // Opened to add a task: the form near the top is what matters, so stay there
    if (intent?.kind === 'addTask') return
    const body = end.current?.closest('.panel-body')
    if (body) body.scrollTop = body.scrollHeight
  }, [conv])

  const generate = async () => {
    setState('drafting'); setNotice(null)
    try { setBody((await api.workspace.draft(messageId, taskId ?? undefined)).text); box.current?.focus() } catch (e) { setNotice(errText(e)) } finally { setState('idle') }
  }
  // Disposition buttons on the task list ask for "reply here" or "generate" through `intent`
  useEffect(() => {
    if (!intent) return
    box.current?.focus()
    if (intent.kind === 'addTask') return
    if (intent.kind === 'generate') void generate()
  }, [intent?.nonce])

  const send = async () => {
    setState('sending'); setNotice(null)
    try {
      const r = await api.workspace.reply(messageId, body)
      setBody(''); setNotice(`Sent to ${r.to}.`); await load(); onSent()
    } catch (e) { setNotice(errText(e)) } finally { setState('idle') }
  }

  if (error) return <p className="muted alert" role="alert">{error}</p>
  if (!conv) return <p className="muted">Loading conversation…</p>

  return (
    <div className="conversation">
      <div className="row between">
        <span className="row truncate">
          <span className="strong truncate">{conv.title}</span>
          <TagChips tags={meta?.tags} />
          <MessageTriageMenu messageId={messageId} importance={meta?.importance} tags={meta?.tags} onChanged={onSent} align="left" />
        </span>
        {conv.url && <a className="small nowrap" href={conv.url} target="_blank" rel="noreferrer">Open in {conv.system.slug === 'gmail' ? 'Gmail' : 'Chat'} <Icon name="external" size={12} /></a>}
      </div>
      <MessageTasks messageId={messageId} title={conv.title} openForm={intent?.kind === 'addTask' ? intent.nonce : 0} currentTaskId={taskId} onSelectTask={onSelectTask} onChanged={onSent} />
      <ol className="entries" aria-label="Conversation">
        {conv.entries.map((e) => (
          <li key={e.id} className={`entry${e.mine ? ' mine' : ''}${e.system ? ' system' : ''}`}>
            <div className="small muted">
              {e.mine ? 'You' : e.system ? 'Delivery notice' : e.from} · {fmtWhen(e.at)}
              {e.undelivered && <span className="pill err small"> Not delivered</span>}
            </div>
            <div className="bubble">{e.body}</div>
          </li>
        ))}
        {conv.entries.length === 0 && <li className="muted small">No messages to show.</li>}
      </ol>
      <div ref={end} />
      {conv.replyTo && (
        <div className="composer">
          {conv.warning && <p className="small reply-warning" role="note">{conv.warning}</p>}
          <label className="small muted" htmlFor="reply">Reply to {conv.replyTo}</label>
          <textarea id="reply" ref={box} rows={5} value={body} onChange={(e) => { setBody(e.target.value); if (state === 'confirm') setState('idle') }} placeholder="Write a reply" disabled={state === 'sending'} />
          {state === 'confirm' ? (
            <div className="row wrap confirm" role="group" aria-label="Confirm send">
              <span className="small">Send this to {conv.replyTo} from {conv.system.label}?</span>
              <span className="spacer" />
              <button onClick={() => setState('idle')}>Cancel</button>
              <button className="primary" onClick={() => void send()}>Confirm send</button>
            </div>
          ) : (
            <div className="row wrap">
              <button onClick={() => void generate()} disabled={state !== 'idle'}><Icon name="sparkle" size={14} /> {state === 'drafting' ? 'Drafting…' : 'Generate draft'}</button>
              <span className="spacer" />
              <button className="primary" onClick={() => setState('confirm')} disabled={!body.trim() || state !== 'idle'}>{state === 'sending' ? 'Sending…' : 'Send'}</button>
            </div>
          )}
          {notice && <p className="small" role="status">{notice}</p>}
        </div>
      )}
    </div>
  )
}

function PomodoroTimer({ value, onChange }: { value: Pomodoro; onChange: (p: Pomodoro | null) => void }) {
  const [, tick] = useState(0)
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 1000); return () => clearInterval(t) }, [])
  const left = Math.max(0, (value.paused ?? value.endsAt) - (value.paused ? 0 : Date.now()))
  const remaining = value.paused ? value.endsAt - value.paused : left
  useEffect(() => {
    if (!value.paused && left === 0) onChange(value.phase === 'focus' ? { ...value, phase: 'break', endsAt: Date.now() + 5 * 60_000 } : null)
  }, [left === 0])
  const mm = String(Math.floor(remaining / 60_000)).padStart(2, '0')
  const ss = String(Math.floor((remaining % 60_000) / 1000)).padStart(2, '0')
  return (
    <div className="pomodoro row" role="timer" aria-live="off">
      <span className="small muted">{value.phase === 'focus' ? 'Focus' : 'Break'}</span>
      <span className="clock">{mm}:{ss}</span>
      <span className="spacer" />
      {value.paused
        ? <button onClick={() => onChange({ ...value, endsAt: Date.now() + (value.endsAt - value.paused!), paused: null })}>Resume</button>
        : <button onClick={() => onChange({ ...value, paused: Date.now() })}>Pause</button>}
      <button onClick={() => onChange(null)}>Stop</button>
    </div>
  )
}

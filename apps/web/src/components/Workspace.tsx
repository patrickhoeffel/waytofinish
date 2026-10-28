import { useEffect, useRef, useState } from 'react'
import type { CommitmentView, Conversation, MailSearchHit, MeetingMessages, MessageMeetings, MessageView, SourceGrouping, TargetGroup, TaskContext } from '@weftotum/schema'
import { ApiError } from '@weftotum/ui-core'
import { api } from '../api'
import { Icon } from './Icon'
import { TaskEditor } from './TaskList'
import { GROUPINGS, Segmented } from './Segmented'
import { fmtRange, fmtWhen, fromLocalInput, laterOptions } from './time'
import { parts as zparts, zonedTime } from './zone'
import { MessageTriageMenu, TagChips } from './TriageControls'
import { Checklist, ChecklistItemBadge, MaterialsList, joinLabel } from './Materials'
import { ChatPanel } from './Chat'

export type WorkspaceMode = 'task' | SourceGrouping | 'chat'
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
  // Chat stays mounted once opened, so switching views does not cut off a reply in progress
  const [chatOpened, setChatOpened] = useState(p.mode === 'chat')
  useEffect(() => { if (p.mode === 'chat') setChatOpened(true) }, [p.mode])
  const chatting = p.mode === 'chat'
  const selected = p.taskId ? p.tasks.find((t) => t.id === p.taskId) : undefined
  return (
    <section className="panel" aria-labelledby="workspace-heading">
      <header className="panel-head">
        <h2 id="workspace-heading">Workspace</h2>
        <Segmented label="Workspace view" value={p.mode} options={[{ value: 'task' as const, label: 'Task' }, { value: 'chat' as const, label: 'Chat' }]} onChange={p.onMode} />
      </header>
      <div className={`panel-body${chatting ? ' chat-mode' : ''}`}>
        {chatOpened && (
          <div className="chat-host" hidden={!chatting}>
            <ChatPanel selectedTask={selected ? { id: selected.id, title: selected.title } : null} onShowTask={() => p.onMode('task')} onTasksChanged={p.onChanged} />
          </div>
        )}
        {p.mode === 'task' && <TaskView {...p} />}
        {p.mode !== 'task' && p.mode !== 'chat' && <Targets grouping={p.mode} tasks={p.tasks} onSelectTask={p.onSelectTask} version={p.version} />}
      </div>
    </section>
  )
}

function Targets({ grouping, tasks, onSelectTask, version }: { grouping: SourceGrouping; tasks: CommitmentView[]; onSelectTask: (id: string) => void; version: number }) {
  const [groups, setGroups] = useState<TargetGroup[] | null>(null)
  // Which groups are open, remembered per grouping; all start closed so the column scans quickly
  const storeKey = `weftotum.targets.open.${grouping}`
  const [open, setOpen] = useState<Record<string, boolean>>(() => { try { return JSON.parse(localStorage.getItem(storeKey) ?? '{}') as Record<string, boolean> } catch { return {} } })
  useEffect(() => { try { setOpen(JSON.parse(localStorage.getItem(storeKey) ?? '{}') as Record<string, boolean>) } catch { setOpen({}) } }, [storeKey])
  const toggle = (key: string) => setOpen((o) => {
    const n = { ...o, [key]: !o[key] }
    try { localStorage.setItem(storeKey, JSON.stringify(n)) } catch { /* convenience only */ }
    return n
  })
  useEffect(() => { setGroups(null); api.workspace.targets(grouping).then(setGroups, () => setGroups([])) }, [grouping, version])
  const byId = new Map(tasks.map((t) => [t.id, t]))
  if (!groups) return <p className="muted">Loading…</p>
  if (groups.length === 0) return <p className="muted">No open tasks.</p>
  const allOpen = groups.every((g) => open[g.key])
  const setAll = (v: boolean) => {
    const n = Object.fromEntries(groups.map((g) => [g.key, v]))
    setOpen(n)
    try { localStorage.setItem(storeKey, JSON.stringify(n)) } catch { /* convenience only */ }
  }
  return (
    <>
      <div className="row targets-tools">
        <span className="spacer" />
        <button className="link small" onClick={() => setAll(!allOpen)}>{allOpen ? 'Collapse all' : 'Expand all'}</button>
      </div>
      <ul className="groups">
        {groups.map((g) => {
          const isOpen = !!open[g.key]
          const items = g.taskIds.map((id) => byId.get(id)).filter((t): t is CommitmentView => !!t)
          const next = items.find((t) => t.startsAt ?? t.dueAt)
          return (
            <li key={g.key} className="group target-group">
              <div className="group-head">
                <button className="disclose" aria-expanded={isOpen} aria-label={`${isOpen ? 'Collapse' : 'Expand'} ${g.label}`} onClick={() => toggle(g.key)}>
                  <span className={`chev${isOpen ? ' open' : ''}`}><Icon name="chevron" size={14} /></span>
                </button>
                <button className="group-name" onClick={() => toggle(g.key)}>
                  <span className="truncate">{g.label}</span>
                  <span className="muted small truncate">{[g.sublabel, !isOpen && next ? `next ${fmtWhen(next.startsAt ?? next.dueAt)}` : null].filter(Boolean).join(' · ')}</span>
                </button>
                <span className="pill small">{g.taskIds.length}</span>
              </div>
              {isOpen && (
                <ul className="target-items">
                  {items.map((t) => (
                    <li key={t.id}>
                      <button className="target-item" onClick={() => onSelectTask(t.id)}>
                        <span className="truncate strong">{t.kind === 'meeting' && <Icon name="calendar" size={12} />} {t.title}</span>
                        <span className="muted small truncate">
                          {t.kind === 'meeting' && t.startsAt ? fmtRange(t.startsAt, t.endsAt) : t.dueAt ? `due ${fmtWhen(t.dueAt)}` : 'no date'}
                          {t.status !== 'open' ? ` · ${t.status.replace('_', ' ')}` : ''}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          )
        })}
      </ul>
    </>
  )
}

/** Tasks to open straight into the editor once they load (a prep or follow-up just added) */
const editOnOpen = new Set<string>()
export const editWhenOpened = (taskId: string) => { editOnOpen.add(taskId) }

export function TaskView(p: Parameters<typeof Workspace>[0]) {
  const [ctx, setCtx] = useState<TaskContext | null>(null)
  const [editing, setEditing] = useState(false)
  const [activeMessage, setActiveMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    setCtx(null); setError(null)
    if (!p.taskId) { setActiveMessage(p.messageId); return }
    api.workspace.task(p.taskId).then((c) => {
      setCtx(c); setActiveMessage(c.messages[0]?.id ?? c.relatedMessages?.[0]?.id ?? null)
      if (editOnOpen.delete(c.task.id)) setEditing(true)
    }, (e) => setError(errText(e)))
  }, [p.taskId, p.messageId, p.version])
  useEffect(() => setEditing(false), [p.taskId])

  if (!p.taskId && !p.messageId) {
    return <p className="muted empty">Select a task to see who it is for and where it came from, or pick a message under Sources to read and reply.</p>
  }
  if (error) return <p className="muted alert" role="alert">{error}</p>
  if (p.taskId && !ctx) return <p className="muted">Loading…</p>

  return (
    <div className="stack">
      {ctx && (
        <div className="card target">
          {editing ? (
            // The Workspace is where a task gets finished, so it is also where it gets edited
            <ul className="tasks flush target-editor">
              <TaskEditor t={ctx.task} onDone={() => setEditing(false)} update={(patch) => api.commitments.update(ctx.task.id, patch).then(p.onChanged)} />
            </ul>
          ) : (
            <>
              <div className="row between target-head">
                <div className="strong">{ctx.task.title}</div>
                <button className="icon" aria-label={`Edit ${ctx.task.title}`} title="Edit" onClick={() => setEditing(true)}><Icon name="edit" size={14} /></button>
              </div>
              <div className="small muted">
                {ctx.task.status.replace('_', ' ')}{ctx.task.dueAt ? ` · due ${fmtWhen(ctx.task.dueAt)}` : ''}{ctx.task.completedAt ? ` · completed ${fmtWhen(ctx.task.completedAt)}` : ''}
              </div>
            </>
          )}
          <dl className="facts">
            {ctx.owedTo && <><dt>For</dt><dd>{ctx.owedTo.name}{ctx.owedTo.email && <span className="muted"> · {ctx.owedTo.email}</span>}</dd></>}
            {ctx.waitingOn && <><dt>Waiting on</dt><dd>{ctx.waitingOn.name}{ctx.waitingOn.email && <span className="muted"> · {ctx.waitingOn.email}</span>}</dd></>}
            {ctx.project && <><dt>Project</dt><dd>{ctx.project.name}</dd></>}
            {ctx.messages[0] && <><dt>Via</dt><dd>{ctx.messages[0].system.label}</dd></>}
            {!ctx.messages.length && !ctx.meeting && <><dt>Source</dt><dd>Added by you</dd></>}
          </dl>
          {ctx.task.summary && <p className="small">{ctx.task.summary}</p>}
          {ctx.evidence && <blockquote className="small">“{ctx.evidence}”</blockquote>}
          {ctx.task.checklist && ctx.task.checklist.length > 0 && (
            <div className="materials">
              <div className="row between"><span className="section-label">Checklist</span><ChecklistItemBadge task={ctx.task} /></div>
              <Checklist task={ctx.task} docs={ctx.materials} onChanged={p.onChanged} />
            </div>
          )}
          {!ctx.meeting && <MaterialsList docs={ctx.materials ?? []} onChanged={p.onChanged} />}
          {p.pomodoro?.taskId === ctx.task.id && <PomodoroTimer value={p.pomodoro} onChange={p.onPomodoro} />}
          {ctx.meeting && <MeetingCard ctx={ctx} onSelectTask={p.onSelectTask} onChanged={p.onChanged} activeMessage={activeMessage} onOpenMessage={setActiveMessage} />}
          {ctx.messages.length > 1 && !ctx.meeting && (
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

function MeetingCard({ ctx, onSelectTask, onChanged, activeMessage, onOpenMessage }: { ctx: TaskContext; onSelectTask: (id: string) => void; onChanged: () => void; activeMessage: string | null; onOpenMessage: (id: string) => void }) {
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
    // A new prep or follow-up opens ready to rename, the way it did in the classic list
    try { const t = await api.workspace.addLinked(ctx.task.id, kind); editWhenOpened(t.id); onChanged(); onSelectTask(t.id) } finally { setBusy(false) }
  }
  const [openChecklist, setOpenChecklist] = useState<string | null>(null)
  // A prep or follow-up being edited right where it's listed
  const [editSub, setEditSub] = useState<string | null>(null)
  const item = (t: CommitmentView) => editSub === t.id ? (
    <TaskEditor key={t.id} t={t} onDone={() => setEditSub(null)} update={(patch) => api.commitments.update(t.id, patch).then(onChanged)} />
  ) : (
    <li key={t.id}>
      <div className="row prep-row">
        <button className={`message${t.id === ctx.task.id ? ' selected' : ''}`} onClick={() => onSelectTask(t.id)}>
          <span className={`truncate${t.status === 'done' ? ' done-text' : ''}`}>{t.title}</span>
          <span className="muted small">{t.status === 'done' ? `done ${fmtWhen(t.completedAt)}` : t.dueAt ? `due ${fmtWhen(t.dueAt)}` : t.status}</span>
        </button>
        {t.status !== 'done' && (
          <span className="sub-actions">
            <button className="icon ok" aria-label={`Done: ${t.title}`} title="Done" onClick={() => void api.commitments.update(t.id, { status: 'done' }).then(onChanged)}><Icon name="check" size={13} /></button>
            <button className="icon" aria-label={`Edit ${t.title}`} title="Edit" onClick={() => setEditSub(t.id)}><Icon name="edit" size={13} /></button>
          </span>
        )}
        {t.checklist && t.checklist.length > 0 && (
          <button className="small badge-button" aria-expanded={openChecklist === t.id} aria-label={`Checklist for ${t.title}`} onClick={() => setOpenChecklist(openChecklist === t.id ? null : t.id)}>
            <ChecklistItemBadge task={t} />
          </button>
        )}
      </div>
      {openChecklist === t.id && <Checklist task={t} docs={ctx.materials} onChanged={onChanged} />}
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
        {m.meetUrl && <a className="small" href={m.meetUrl} target="_blank" rel="noopener noreferrer"><Icon name="video" size={13} /> {joinLabel(m)}</a>}
        {m.meetUrl && m.joinFrom && <span className="small muted">link from {m.joinFrom}</span>}
        {m.url && <a className="small" href={m.url} target="_blank" rel="noreferrer">Open in Google Calendar</a>}
      </div>
      <RelatedMessages ctx={ctx} activeMessage={activeMessage} onOpenMessage={onOpenMessage} onChanged={onChanged} />
      <MaterialsList docs={ctx.materials ?? []} onChanged={onChanged} />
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
 * Emails and chats linked to a meeting: read and reply to them from the meeting, unlink them, or link
 * more with a searchable picker (likely ones first: from attendees or sharing words with the title).
 */
function RelatedMessages({ ctx, activeMessage, onOpenMessage, onChanged }: { ctx: TaskContext; activeMessage: string | null; onOpenMessage: (id: string) => void; onChanged: () => void }) {
  const related = ctx.relatedMessages ?? []
  const eventId = ctx.meeting!.eventId
  const [picking, setPicking] = useState(false)
  const [data, setData] = useState<MeetingMessages | null>(null)
  const [q, setQ] = useState('')
  const [chosen, setChosen] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const [mail, setMail] = useState<{ q: string; hits: MailSearchHit[]; errors: string[] } | null>(null)
  const [searching, setSearching] = useState(false)
  // Likely material is shown without opening the picker
  useEffect(() => { api.workspace.meetingMessages(eventId).then(setData, () => setData(null)) }, [eventId, related.length])
  const keep = async (id: string) => { await api.workspace.linkMeeting(id, eventId); onChanged() }
  const linkOne = async (id: string) => { await api.workspace.linkMeeting(id, eventId); onChanged() }
  const groups = (['before', 'during', 'after'] as const).map((w) => ({ w, items: related.filter((m) => (m.link?.when ?? 'before') === w) })).filter((g) => g.items.length)
  const label = { before: 'Before the meeting', during: 'During', after: 'After the meeting' }
  const openPicker = () => { setPicking(true); setChosen(new Set()); setQ(''); api.workspace.meetingMessages(eventId).then(setData, () => setData({ linked: [], suggested: [], recent: [] })) }
  const toggle = (id: string) => setChosen((c) => { const n = new Set(c); if (n.has(id)) n.delete(id); else n.add(id); return n })
  const link = async () => {
    setBusy(true)
    try {
      for (const key of chosen) {
        // "gmail:<serverId>:<threadId>" is a search hit; bring it in first unless it is already stored
        let id = key
        if (key.startsWith('gmail:')) {
          const [, serverId, threadId] = key.split(':')
          const hit = mail?.hits.find((h) => h.serverId === serverId && h.threadId === threadId)
          id = hit?.messageId ?? (await api.workspace.importMail(serverId!, threadId!)).messageId
        }
        await api.workspace.linkMeeting(id, eventId)
      }
      setPicking(false); onChanged()
    } finally { setBusy(false) }
  }
  const unlink = async (id: string) => { await api.workspace.unlinkMeeting(id, eventId); onChanged() }
  const match = (m: MessageView) => !q || `${m.title} ${m.from ?? ''} ${m.snippet}`.toLowerCase().includes(q.toLowerCase())
  const suggestedIds = new Set(data?.suggested.map((m) => m.id))
  const row = (m: MessageView) => (
    <li key={m.id}>
      <label className="pick-row">
        <input type="checkbox" checked={chosen.has(m.id)} onChange={() => toggle(m.id)} />
        <span className="pick-text">
          <span className="truncate strong">{m.title}</span>
          <span className="muted small truncate">{m.from ?? m.system.label} · {fmtWhen(m.observedAt)}</span>
        </span>
      </label>
    </li>
  )

  return (
    <div className="linked">
      <div className="row between">
        <span className="section-label">Related messages{related.length ? ` · ${related.length}` : ''}</span>
        <button className="small" onClick={() => (picking ? setPicking(false) : openPicker())}>{picking ? 'Close' : 'Link messages…'}</button>
      </div>
      {groups.map((g) => (
        <div key={g.w}>
          <div className="when-label small muted">{label[g.w]}</div>
          <ul className="messages flush">
            {g.items.map((m) => (
              <li key={m.id} className="row related-row">
                <button className={`message${activeMessage === m.id ? ' selected' : ''}`} style={{ flex: 1, minWidth: 0 }} onClick={() => onOpenMessage(m.id)}>
                  <span className="truncate">{m.title}</span>
                  <span className="muted small truncate">{m.from ?? m.system.label} · {fmtWhen(m.observedAt)}</span>
                  {m.link?.by === 'auto' && <span className="small auto-reason truncate" title={m.link.reason ?? undefined}>Linked automatically{m.link.reason ? `: ${m.link.reason}` : ''}</span>}
                </button>
                {m.link?.by === 'auto' && <button className="icon" aria-label={`Keep ${m.title} linked`} title="Keep" onClick={() => void keep(m.id)}><Icon name="check" size={12} /></button>}
                <button className="icon" aria-label={`${m.link?.by === 'auto' ? 'Undo' : 'Unlink'} ${m.title}`} title={m.link?.by === 'auto' ? 'Undo: not about this meeting' : 'Unlink from this meeting'} onClick={() => void unlink(m.id)}><Icon name="x" size={12} /></button>
              </li>
            ))}
          </ul>
        </div>
      ))}
      {related.length === 0 && !picking && !(data?.suggested.length) && <p className="muted small">Nothing yet. Material for this meeting links here as it arrives, or link it yourself.</p>}
      {!picking && data && data.suggested.length > 0 && (
        <div>
          <div className="when-label small muted">Might be related</div>
          <ul className="messages flush">
            {data.suggested.map((m) => (
              <li key={m.id} className="row related-row">
                <button className="message" style={{ flex: 1, minWidth: 0 }} onClick={() => onOpenMessage(m.id)}>
                  <span className="truncate">{m.title}</span>
                  <span className="muted small truncate">{m.from ?? m.system.label} · {fmtWhen(m.observedAt)}</span>
                  {m.link?.reason && <span className="small muted truncate" title={m.link.reason}>{m.link.reason}</span>}
                </button>
                <button className="small" onClick={() => void linkOne(m.id)}>Link</button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {picking && (
        <div className="card picker" role="group" aria-label="Link messages to this meeting">
          <input aria-label="Search messages" placeholder="Search your mail: words, from:name, subject:…" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
          {!data && <p className="muted small">Loading…</p>}
          {data && data.suggested.filter(match).length > 0 && <><div className="section-label">Likely</div><ul className="pick-list">{data.suggested.filter(match).map(row)}</ul></>}
          {q.trim().length >= 3 && (
            <>
              <div className="section-label">In Gmail{searching ? ' · searching…' : mail ? ` · ${mail.hits.length}` : ''}</div>
              {mail && mail.hits.length === 0 && !searching && <p className="muted small">No Gmail threads match “{mail.q}”.</p>}
              {mail?.errors.map((e) => <p key={e} className="muted small alert">{e}</p>)}
              <ul className="pick-list">
                {mail?.hits.filter((h) => !h.messageId || !related.some((m) => m.id === h.messageId)).map((h) => {
                  const key = `gmail:${h.serverId}:${h.threadId}`
                  return (
                    <li key={key}>
                      <label className="pick-row">
                        <input type="checkbox" checked={chosen.has(key)} onChange={() => toggle(key)} />
                        <span className="pick-text">
                          <span className="truncate strong">{h.subject}{h.messages > 1 ? ` (${h.messages})` : ''}</span>
                          <span className="muted small truncate">{h.from} · {fmtWhen(h.date)} · {h.account}</span>
                          <span className="small clamp2">{h.snippet}</span>
                        </span>
                      </label>
                    </li>
                  )
                })}
              </ul>
            </>
          )}
          {data && <><div className="section-label">{q.trim().length >= 3 ? 'Already here' : 'Recent'}</div><ul className="pick-list">{data.recent.filter((m) => !suggestedIds.has(m.id)).filter((m) => q || m.importance !== 'ignore').filter(match).slice(0, 60).map(row)}</ul>{!q && <p className="muted small">Messages triaged as Ignore are hidden; search to find them.</p>}</>}
          <div className="row"><span className="spacer" /><button onClick={() => setPicking(false)}>Cancel</button><button className="primary" disabled={chosen.size === 0 || busy} onClick={() => void link()}>{busy ? 'Linking…' : `Link ${chosen.size || ''}`.trim()}</button></div>
        </div>
      )}
    </div>
  )
}

/** The meetings a message is linked to, with suggestions and a picker of upcoming meetings. */
function MeetingLinks({ messageId, onSelectTask, onChanged }: { messageId: string; onSelectTask: (id: string) => void; onChanged: () => void }) {
  const [data, setData] = useState<MessageMeetings | null>(null)
  const [open, setOpen] = useState(false)
  const load = () => api.workspace.messageMeetings(messageId).then(setData, () => setData(null))
  useEffect(() => { setOpen(false); void load() }, [messageId])
  if (!data) return null
  const link = async (eventId: string) => { await api.workspace.linkMeeting(messageId, eventId); setOpen(false); await load(); onChanged() }
  const unlink = async (eventId: string) => { await api.workspace.unlinkMeeting(messageId, eventId); await load(); onChanged() }
  return (
    <div className="meeting-links row wrap">
      {data.linked.map((m) => (
        <span key={m.eventId} className="chip">
          <Icon name="calendar" size={12} />
          <button className="link small" onClick={() => m.taskId && onSelectTask(m.taskId)} title={m.by === 'auto' && m.reason ? `Linked automatically: ${m.reason}` : undefined}>{m.title} · {fmtWhen(m.start)}{m.by === 'auto' ? ' · auto' : ''}</button>
          <button aria-label={`${m.by === 'auto' ? 'Undo link to' : 'Unlink from'} ${m.title}`} onClick={() => void unlink(m.eventId)}><Icon name="x" size={11} /></button>
        </span>
      ))}
      {data.linked.length === 0 && data.suggested[0] && (
        <span className="small muted">Looks related to <button className="link small" onClick={() => void link(data.suggested[0]!.eventId)}>{data.suggested[0].title}</button> ({data.suggested[0].reason}).</span>
      )}
      <span className="menu-anchor">
        <button className="small" aria-expanded={open} onClick={() => setOpen(!open)}><Icon name="calendar" size={12} /> Link to meeting</button>
        {open && (
          <span className="menu meeting-menu" role="menu">
            {data.suggested.length > 0 && <span className="section-label">Likely</span>}
            {data.suggested.map((m) => <button role="menuitem" key={m.eventId} onClick={() => void link(m.eventId)}><span className="truncate">{m.title}</span><span className="muted small">{fmtWhen(m.start)} · {m.reason}</span></button>)}
            <span className="section-label">Upcoming</span>
            {data.upcoming.map((m) => <button role="menuitem" key={m.eventId} onClick={() => void link(m.eventId)}><span className="truncate">{m.title}</span><span className="muted small">{fmtWhen(m.start)}</span></button>)}
            {data.upcoming.length === 0 && <span className="muted small">No upcoming meetings.</span>}
          </span>
        )}
      </span>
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
      <MaterialsList docs={conv.documents ?? []} label="Attachments & links" onChanged={() => { void load(); onSent() }} />
      <MeetingLinks messageId={messageId} onSelectTask={onSelectTask} onChanged={onSent} />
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

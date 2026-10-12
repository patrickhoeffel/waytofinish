import { useCallback, useEffect, useMemo, useState, useRef } from 'react'
import type { CommitmentView, SourceGrouping } from '@weftotum/schema'
import { api } from '../api'
import { CalendarStrip } from '../components/CalendarStrip'
import { ColumnSplitter, useColumnWidths } from '../components/ColumnSplitter'
import { periodOf, type Zoom } from '../components/period'
import { SourcesPanel, type SourceFilter } from '../components/SourcesPanel'
import { TaskList, type Disposition } from '../components/TaskList'
import { Workspace, type Pomodoro, type WorkspaceMode } from '../components/Workspace'

const remembered = <T extends string>(key: string, fallback: T, allowed: readonly T[]): T => {
  try { const v = localStorage.getItem(key) as T | null; return v && allowed.includes(v) ? v : fallback } catch { return fallback }
}
const remember = (key: string, v: string) => { try { localStorage.setItem(key, v) } catch { /* convenience only */ } }

/**
 * Three columns: sources (what the agents read), the task list (40%, the center of the app), and
 * the workspace (where a task is headed, its conversation, and a reply box). Narrow screens show
 * one column at a time with tabs.
 */
export function HomePage() {
  const [widths, setWidths] = useColumnWidths()
  const columnsRef = useRef<HTMLDivElement>(null)
  const [tasks, setTasks] = useState<CommitmentView[] | null>(null)
  const [completed, setCompleted] = useState<CommitmentView[]>([])
  const [version, setVersion] = useState(0)
  const [sourceGrouping, setSourceGrouping] = useState<SourceGrouping>(() => remembered('weftotum.sources', 'system', ['system', 'sender', 'project', 'tag']))
  const [mode, setMode] = useState<WorkspaceMode>(() => remembered('weftotum.workspace', 'task', ['task', 'system', 'sender', 'project', 'chat']))
  const [filter, setFilter] = useState<SourceFilter>(null)
  const [taskId, setTaskId] = useState<string | null>(null)
  const [messageId, setMessageId] = useState<string | null>(null)
  const [intent, setIntent] = useState<{ kind: 'reply' | 'generate' | 'addTask'; nonce: number } | null>(null)
  const [pomodoro, setPomodoro] = useState<Pomodoro | null>(null)
  const [tab, setTab] = useState<'sources' | 'tasks' | 'workspace'>('tasks')
  const [urls, setUrls] = useState<Record<string, string | null>>({})
  // The strip's period drives the task list too. Always opens on today.
  const [zoom, setZoom] = useState<Zoom>('day')
  const [anchor, setAnchor] = useState(() => new Date())
  const { from, to } = periodOf(zoom, anchor)
  const period = useMemo(() => ({ from, to }), [from.getTime(), to.getTime()])

  const reload = useCallback(() => {
    api.commitments.list().then(setTasks, () => setTasks([]))
    api.commitments.completed().then(setCompleted, () => setCompleted([]))
    setVersion((v) => v + 1)
  }, [])
  useEffect(reload, [reload])

  // Calendar meetings become tasks: sync on load and every ten minutes (no model calls involved)
  useEffect(() => {
    const run = () => api.calendar.sync().then(reload, () => {})
    void run()
    const t = setInterval(run, 10 * 60_000)
    return () => clearInterval(t)
  }, [reload])

  // Source links for the "Open in source app" disposition, from the task's first message
  useEffect(() => {
    if (!tasks) return
    const missing = tasks.filter((t) => t.source && !(t.id in urls))
    if (missing.length === 0) return
    Promise.all(missing.map((t) => api.workspace.task(t.id).then((c) => [t.id, c.messages[0]?.url ?? null] as const, () => [t.id, null] as const)))
      .then((pairs) => setUrls((u) => ({ ...u, ...Object.fromEntries(pairs) })))
  }, [tasks])

  /**
   * Selecting a task shows it in the Workspace, except while you are chatting: then the chat stays and
   * offers "Back to task". show: true always switches (actions that need the task view, like Reply).
   */
  const selectTask = (id: string, o: { show?: boolean } = {}) => {
    setTaskId(id); setMessageId(null)
    if (mode === 'chat' && !o.show) return
    setMode('task'); remember('weftotum.workspace', 'task'); setTab('workspace')
  }
  // From the calendar strip: the meeting is selected (its card fills the Workspace) and brought into
  // view in the task list, with its prep and follow-ups open, so more can be added from its rail
  const [reveal, setReveal] = useState<{ id: string; nonce: number } | null>(null)
  const openMeeting = (id: string) => {
    if (filter && !filter.taskIds.includes(id)) setFilter(null)
    setTaskId(id); setMessageId(null)
    if (mode !== 'chat') { setMode('task'); remember('weftotum.workspace', 'task') }
    setTab('tasks')
    setReveal({ id, nonce: Date.now() })
  }
  const selectMessage = (id: string) => { setMessageId(id); setTaskId(null); setMode('task'); setTab('workspace') }

  const onDisposition = async (t: CommitmentView, d: Disposition) => {
    selectTask(t.id, { show: true })
    if (d === 'begin') {
      if (t.status !== 'in_progress') await api.commitments.update(t.id, { status: 'in_progress' })
      setPomodoro({ taskId: t.id, phase: 'focus', endsAt: Date.now() + 25 * 60_000, paused: null })
      reload()
    } else if (d === 'reply' || d === 'generate') {
      setIntent({ kind: d, nonce: Date.now() })
    }
  }

  return (
    <div className="home">
      <CalendarStrip tasks={tasks ?? []} onSelectTask={selectTask} onOpenMeeting={openMeeting} version={version} zoom={zoom} anchor={anchor} onZoom={setZoom} onAnchor={setAnchor} />
      <div className="tabs" role="tablist" aria-label="Columns">
        {(['sources', 'tasks', 'workspace'] as const).map((t) => (
          <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>{t[0]!.toUpperCase() + t.slice(1)}</button>
        ))}
      </div>
      <div className="columns" data-tab={tab} ref={columnsRef} style={{ gridTemplateColumns: `${widths[0]}% ${widths[1]}% ${widths[2]}%` }}>
        <ColumnSplitter index={0} widths={widths} onChange={setWidths} container={columnsRef} label="Resize sources and tasks" />
        <ColumnSplitter index={1} widths={widths} onChange={setWidths} container={columnsRef} label="Resize tasks and workspace" />
        <div className="col col-sources">
          <SourcesPanel
            grouping={sourceGrouping}
            onGrouping={(g) => { setSourceGrouping(g); remember('weftotum.sources', g); setFilter(null) }}
            filter={filter}
            onFilter={(f) => { setFilter(f); if (f) setTab('tasks') }}
            selectedMessageId={messageId}
            onSelectMessage={selectMessage}
            onSelectTask={selectTask}
            onAddTask={(id) => { selectMessage(id); setIntent({ kind: 'addTask', nonce: Date.now() }) }}
            version={version}
          />
        </div>
        <div className="col col-tasks">
          <TaskList
            tasks={tasks}
            completed={completed}
            period={period}
            filter={filter}
            onClearFilter={() => setFilter(null)}
            selectedId={taskId}
            onSelect={selectTask}
            onDisposition={(t, d) => void onDisposition(t, d)}
            sourceUrl={(t) => urls[t.id] ?? null}
            onChanged={reload}
            onDeleted={(ids) => { if (taskId && ids.includes(taskId)) setTaskId(null) }}
            reveal={reveal}
          />
        </div>
        <div className="col col-workspace">
          <Workspace
            mode={mode}
            onMode={(m) => { setMode(m); remember('weftotum.workspace', m) }}
            taskId={taskId}
            messageId={messageId}
            onSelectTask={selectTask}
            tasks={tasks ?? []}
            intent={intent}
            pomodoro={pomodoro}
            onPomodoro={setPomodoro}
            version={version}
            onChanged={reload}
          />
        </div>
      </div>
    </div>
  )
}

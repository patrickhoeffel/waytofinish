import { useCallback, useEffect, useRef, useState } from 'react'
import type { CommitmentView, SourceGrouping, TaskboardView, TodoItem, TodoView } from '@weftotum/schema'
import { api } from '../api'
import { CalendarStrip } from '../components/CalendarStrip'
import { ColumnSplitter, useColumnWidths } from '../components/ColumnSplitter'
import type { Zoom } from '../components/period'
import { SourcesPanel, type SourceFilter } from '../components/SourcesPanel'
import { Workspace, type Pomodoro, type WorkspaceMode } from '../components/Workspace'
import { BoardEditor, BoardSwitcher, StarterBoards, type STARTERS } from '../components/boards/Boards'
import { TodoList, flatItems } from '../components/todo/TodoList'
import { TodoActions, UndoToast, type TodoAction } from '../components/todo/TodoActions'
import { laterOptions } from '../components/time'
import { usePreferences } from '../components/preferences'
import { SYNCED } from '../components/SyncButton'

const remembered = <T extends string>(key: string, fallback: T, allowed: readonly T[]): T => {
  try { const v = localStorage.getItem(key) as T | null; return v && allowed.includes(v) ? v : fallback } catch { return fallback }
}
const remember = (key: string, v: string) => { try { localStorage.setItem(key, v) } catch { /* convenience only */ } }
const loadBoard = () => { try { return localStorage.getItem('wtf.board') ?? 'all' } catch { return 'all' } }

/**
 * Three columns, each with one job. Sources (left): where things come from, with the Taskboard
 * lens; picking one narrows the list. To do (center): the prioritized list, and only that: every
 * row a verb. Workspace (right): everything needed to finish the selected item; finishing it moves
 * on to the next. Narrow screens show one column at a time with tabs.
 */
export function HomePage() {
  const [widths, setWidths] = useColumnWidths()
  const columnsRef = useRef<HTMLDivElement>(null)
  const [tasks, setTasks] = useState<CommitmentView[] | null>(null)
  const [completed, setCompleted] = useState<CommitmentView[]>([])
  const [todo, setTodo] = useState<TodoView | null>(null)
  const [todoError, setTodoError] = useState<string | null>(null)
  const [version, setVersion] = useState(0)
  const [sourceGrouping, setSourceGrouping] = useState<SourceGrouping>(() => remembered('weftotum.sources', 'system', ['system', 'sender', 'project', 'tag']))
  const [mode, setMode] = useState<WorkspaceMode>(() => remembered('weftotum.workspace', 'task', ['task', 'chat']))
  const [filter, setFilter] = useState<SourceFilter>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [taskId, setTaskId] = useState<string | null>(null)
  const [messageId, setMessageId] = useState<string | null>(null)
  const [intent, setIntent] = useState<{ kind: 'reply' | 'generate' | 'addTask'; nonce: number } | null>(null)
  const [pomodoro, setPomodoro] = useState<Pomodoro | null>(null)
  const [tab, setTab] = useState<'sources' | 'tasks' | 'workspace'>('tasks')
  const [zoom, setZoom] = useState<Zoom>('day')
  const [anchor, setAnchor] = useState(() => new Date())
  const [board, setBoardState] = useState<string>(loadBoard)
  const [boards, setBoards] = useState<TaskboardView[]>([])
  const [boardsLoaded, setBoardsLoaded] = useState(false)
  const [editing, setEditing] = useState<TaskboardView | null>(null)
  const [busy, setBusy] = useState(false)
  const [toast, setToast] = useState<{ text: string; id: string } | null>(null)
  // Where the selection was, so it can move to the next row when its item is finished
  const lastIndex = useRef(0)

  const reload = useCallback(() => {
    api.commitments.list().then(setTasks, () => setTasks([]))
    api.commitments.completed().then(setCompleted, () => setCompleted([]))
    setVersion((v) => v + 1)
  }, [])
  useEffect(reload, [reload])
  useEffect(() => {
    api.todo.view({ board }).then((v) => { setTodo(v); setTodoError(null) }, (e) => setTodoError(e instanceof Error ? e.message : String(e)))
  }, [board, version])
  useEffect(() => { api.taskboards.list().then((b) => { setBoards(b); setBoardsLoaded(true) }, () => setBoardsLoaded(true)) }, [version])

  const { prefs: { autoSync }, loaded: prefsLoaded } = usePreferences()
  // The server syncs on its own (Settings › Preferences › Sync in the background): with it on, pick
  // up calendar changes on load and show what came in every few minutes. The Sync button reloads too.
  useEffect(() => {
    window.addEventListener(SYNCED, reload)
    if (!prefsLoaded || !autoSync) return () => window.removeEventListener(SYNCED, reload)
    void api.calendar.sync().then(reload, () => {})
    const t = setInterval(reload, 5 * 60_000)
    return () => { clearInterval(t); window.removeEventListener(SYNCED, reload) }
  }, [reload, autoSync, prefsLoaded])

  const items = flatItems(todo, filter)
  const selected = items.find((i) => i.id === selectedId) ?? null
  // The selected item was finished (here, by a sent reply, or elsewhere): move on to the next row
  useEffect(() => {
    if (!todo || !selectedId) return
    const idx = items.findIndex((i) => i.id === selectedId)
    if (idx >= 0) { lastIndex.current = idx; return }
    const next = items[Math.min(lastIndex.current, items.length - 1)]
    if (next) open(next, { keepTab: true })
    else { setSelectedId(null) }
  }, [todo]) // eslint-disable-line react-hooks/exhaustive-deps

  const setBoard = (id: string) => { setBoardState(id); remember('wtf.board', id); setFilter(null); setSelectedId(null) }

  /** Opens an item in the Workspace: its thread, task or meeting */
  function open(i: TodoItem, o: { keepTab?: boolean } = {}) {
    setSelectedId(i.id)
    if (i.refs.messageId && !i.refs.taskId) { setMessageId(i.refs.messageId); setTaskId(null) }
    else if (i.refs.taskId) { setTaskId(i.refs.taskId); setMessageId(null) }
    if (mode !== 'chat') { setMode('task'); remember('weftotum.workspace', 'task') }
    if (!o.keepTab) setTab('workspace')
  }
  const selectTask = (id: string) => {
    const i = items.find((x) => x.refs.taskId === id || (x.refs.prepTaskIds ?? []).includes(id))
    if (i) return open(i)
    setSelectedId(null); setTaskId(id); setMessageId(null); setMode('task'); setTab('workspace')
  }
  const selectMessage = (id: string) => {
    const i = items.find((x) => x.refs.messageId === id && !x.refs.taskId)
    if (i) return open(i)
    setSelectedId(null); setMessageId(id); setTaskId(null); setMode('task'); setTab('workspace')
  }

  const finish = async (i: TodoItem, as: 'read' | 'no_reply' | 'done', label: string) => {
    setBusy(true)
    try {
      await api.todo.handle(i.id, as)
      setToast({ text: label, id: i.id })
      // On a phone, back to the list; it has already moved to the next row
      if (window.matchMedia?.('(max-width: 1024px)').matches) setTab('tasks')
      reload()
    } catch (e) { setTodoError(e instanceof Error ? e.message : String(e)) } finally { setBusy(false) }
  }
  const onAction = async (i: TodoItem, a: TodoAction) => {
    const taskIdOf = i.refs.taskId
    switch (a) {
      case 'read': return finish(i, 'read', 'Marked read')
      case 'no_reply': return finish(i, 'no_reply', 'No reply needed')
      case 'done': return finish(i, 'done', 'Done')
      case 'later':
        if (taskIdOf) { await api.commitments.update(taskIdOf, { dueAt: laterOptions()[1]!.iso }); setToast(null); reload() }
        return
      case 'accept': if (taskIdOf) { await api.commitments.update(taskIdOf, { status: 'open' }); reload() } return
      case 'dismiss': if (taskIdOf) { await api.commitments.update(taskIdOf, { status: 'dropped' }); reload() } return
      case 'make_task': setIntent({ kind: 'addTask', nonce: Date.now() }); return
      case 'draft_nudge': setIntent({ kind: 'generate', nonce: Date.now() }); return
      case 'join': if (i.joinUrl) window.open(i.joinUrl, '_blank', 'noopener'); return
    }
  }
  const undo = async () => {
    if (!toast) return
    const id = toast.id
    setToast(null)
    await api.todo.undo(id).catch(() => {})
    setSelectedId(id)
    reload()
  }
  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(null), 5000); return () => clearTimeout(t) }, [toast])

  const addTask = async (title: string) => {
    const b = boards.find((x) => x.id === board)
    if (b) await api.taskboards.addTask(b.id, title)
    else await api.commitments.create({ title, priority: 0 })
    reload()
  }
  const createBoard = async (s: Pick<(typeof STARTERS)[number], 'name'> & { colorToken?: (typeof STARTERS)[number]['colorToken'] }) => {
    const b = await api.taskboards.create({ name: s.name, ...(s.colorToken ? { colorToken: s.colorToken } : {}) })
    setBoards((x) => [...x, b]); setBoard(b.id); setEditing(b)
  }

  const boardHeader = (
    <div className="sources-boards">
      <BoardSwitcher lens={board} boards={boards} view={todo} onLens={setBoard} onNew={() => void createBoard({ name: 'New board' })} onEdit={setEditing} />
      {boardsLoaded && boards.length === 0 && <StarterBoards onStart={(s) => void createBoard(s)} />}
    </div>
  )

  return (
    <div className="home">
      <CalendarStrip tasks={tasks ?? []} onSelectTask={selectTask} onOpenMeeting={selectTask} version={version} zoom={zoom} anchor={anchor} onZoom={setZoom} onAnchor={setAnchor} />
      <div className="tabs" role="tablist" aria-label="Columns">
        {(['sources', 'tasks', 'workspace'] as const).map((t) => (
          <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>{t === 'tasks' ? 'To do' : t[0]!.toUpperCase() + t.slice(1)}</button>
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
            lens={todo?.lens ?? null}
            header={boardHeader}
          />
        </div>
        <div className="col col-tasks">
          <TodoList
            view={todo}
            tasks={tasks ?? []}
            completed={completed}
            filter={filter}
            onClearFilter={() => setFilter(null)}
            selectedId={selectedId}
            onSelect={(i) => open(i)}
            onQuickDone={(i) => void finish(i, i.verb === 'read' ? 'read' : i.verb === 'reply' ? 'no_reply' : 'done', i.verb === 'read' ? 'Marked read' : i.verb === 'reply' ? 'No reply needed' : 'Done')}
            onAdd={addTask}
            onChanged={reload}
            error={todoError}
          />
        </div>
        <div className="col col-workspace">
          <div className="workspace-stack">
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
            {selected && mode === 'task' && <TodoActions item={selected} busy={busy} onAction={(a) => void onAction(selected, a)} />}
          </div>
        </div>
      </div>
      {toast && <UndoToast text={toast.text} onUndo={() => void undo()} onClose={() => setToast(null)} />}
      {editing && (
        <BoardEditor board={editing} onClose={() => setEditing(null)}
          onSaved={(b) => { setBoards((x) => x.map((y) => (y.id === b.id ? b : y))); setEditing(null); reload() }}
          onDeleted={(id) => { setBoards((x) => x.filter((y) => y.id !== id)); setEditing(null); setBoard('all'); reload() }} />
      )}
    </div>
  )
}

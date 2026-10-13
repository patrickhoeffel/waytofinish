import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router'
import type { CommitmentView, FocusGrouping, FocusItem, FocusQueue, FocusView, TaskboardView } from '@weftotum/schema'
import { ApiError } from '@weftotum/ui-core'
import { api } from '../api'
import { Segmented } from '../components/Segmented'
import { fmtWhen } from '../components/time'
import { FocusOverlay } from '../components/focus/Overlay'
import { CalendarStrip } from '../components/CalendarStrip'
import type { Zoom } from '../components/period'
import { BoardEditor, BoardSwitcher, StarterBoards, tokenColor, type STARTERS } from '../components/focus/Boards'
import { GROUPINGS, LANES, LANE_LABEL, arcPath, colorsFor, lanesOf, layoutRing, linkPath, type Dot, type Lane, type Squelch } from '../components/focus/model'

const SQUELCH_KEY = 'weftotum.focus.squelch'
const GROUPING_KEY = 'weftotum.focus.grouping'
const BOARD_KEY = 'weftotum.focus.board'
const load = <T,>(key: string, fallback: T): T => { try { const v = localStorage.getItem(key); return v ? (JSON.parse(v) as T) : fallback } catch { return fallback } }
const save = (key: string, v: unknown) => { try { localStorage.setItem(key, JSON.stringify(v)) } catch { /* a convenience only */ } }
const PER_LANE = 8
/** Labels always shown for this many of the busiest dots; the rest on hover */
const LABELLED = 12

function useDesktop() {
  const q = '(min-width: 760px)'
  const [desktop, setDesktop] = useState(() => (typeof window === 'undefined' ? true : window.matchMedia(q).matches))
  useEffect(() => {
    const m = window.matchMedia(q)
    const on = () => setDesktop(m.matches)
    m.addEventListener('change', on)
    return () => m.removeEventListener('change', on)
  }, [])
  return desktop
}

/**
 * Filter and Focus (prototype). Around the ring: every input queue, sized by its traffic and
 * coloured by its group. Inside: the five action lanes, Now · Reply · Do · Read · Glance, filtered by
 * the two squelch dials. Hover an item to see where it came from; click a dot to see everything from
 * that source; click a lane to work through it in the Focus Overlay.
 */
export function FocusPage() {
  const desktop = useDesktop()
  const [view, setView] = useState<FocusView | null>(null)
  const [tasks, setTasks] = useState<CommitmentView[]>([])
  const [error, setError] = useState<string | null>(null)
  const [version, setVersion] = useState(0)
  const [lens, setLensState] = useState<string>(() => load(BOARD_KEY, 'all'))
  const [boards, setBoards] = useState<TaskboardView[]>([])
  const [boardsLoaded, setBoardsLoaded] = useState(false)
  const [editing, setEditing] = useState<TaskboardView | null>(null)
  // All and Unsorted keep their squelch and grouping in this browser; each board keeps its own
  const [looseGrouping, setLooseGrouping] = useState<FocusGrouping>(() => load(GROUPING_KEY, 'system'))
  const [looseSquelch, setLooseSquelch] = useState<Squelch>(() => load(SQUELCH_KEY, { importance: 0, urgency: 0 }))
  const board = boards.find((b) => b.id === lens) ?? null
  const grouping: FocusGrouping = board ? board.settings.grouping : looseGrouping
  const squelch: Squelch = board ? { importance: board.settings.importance, urgency: board.settings.urgency } : looseSquelch
  const [overlay, setOverlay] = useState<{ lane: Lane; itemId: string | null; pinned?: FocusItem } | null>(null)
  // The day's meetings across the top, like the classic view; clicking one opens it in Focus
  const [calZoom, setCalZoom] = useState<Zoom>('day')
  const [calAnchor, setCalAnchor] = useState(() => new Date())
  const [zoom, setZoom] = useState<string | null>(null)
  const [hoverItem, setHoverItem] = useState<string | null>(null)
  const [hoverQueue, setHoverQueue] = useState<string | null>(null)
  const [fresh, setFresh] = useState<Set<string>>(new Set())
  const seen = useRef<Set<string> | null>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ w: 1100, h: 640 })

  const settingsTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  // While a board's settings are being saved, a reload must not put the old ones back
  const settingsPending = useRef(false)
  const saveBoardSettings = (b: TaskboardView, settings: Partial<TaskboardView['settings']>) => {
    const next = { ...b, settings: { ...b.settings, ...settings } }
    setBoards((bs) => bs.map((x) => (x.id === b.id ? next : x)))
    settingsPending.current = true
    if (settingsTimer.current) clearTimeout(settingsTimer.current)
    settingsTimer.current = setTimeout(() => {
      void api.taskboards.update(b.id, { settings: next.settings }).catch(() => {}).finally(() => { settingsPending.current = false })
    }, 400)
  }
  const setGrouping = (g: FocusGrouping) => {
    setZoom(null)
    if (board) saveBoardSettings(board, { grouping: g })
    else { setLooseGrouping(g); save(GROUPING_KEY, g) }
  }
  const setSquelch = (s: Squelch) => {
    if (board) saveBoardSettings(board, { importance: s.importance, urgency: s.urgency })
    else { setLooseSquelch(s); save(SQUELCH_KEY, s) }
  }
  const setLens = (id: string) => { setLensState(id); save(BOARD_KEY, id); setZoom(null); setOverlay(null); seen.current = null }

  const reload = useCallback(() => {
    Promise.all([api.focus.view(lens), api.commitments.list(), api.taskboards.list()]).then(([v, t, b]) => {
      setBoards((prev) => (settingsPending.current ? prev : b)); setBoardsLoaded(true)
      const ids = new Set(v.items.map((i) => i.id))
      if (seen.current) {
        const added = new Set([...ids].filter((id) => !seen.current!.has(id)))
        if (added.size) { setFresh(added); setTimeout(() => setFresh(new Set()), 4000) }
      }
      seen.current = ids
      setView(v); setTasks(t); setError(null); setVersion((n) => n + 1)
    }, (e) => {
      if (e instanceof ApiError && e.status === 404 && lens !== 'all') { setLens('all'); return }
      setError(e instanceof Error ? e.message : String(e))
    })
  }, [lens])
  useEffect(reload, [reload])
  // Live: refresh every minute, but never while you are working in the overlay
  useEffect(() => {
    if (overlay) return
    const t = setInterval(reload, 60_000)
    return () => clearInterval(t)
  }, [overlay, reload])

  useEffect(() => {
    const el = stageRef.current
    if (!el) return
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }))
    ro.observe(el)
    return () => ro.disconnect()
  }, [desktop])

  const ring = view?.rings[grouping]
  const colors = useMemo(() => colorsFor(ring), [ring])
  const lanes = useMemo(() => lanesOf(view, squelch), [view, squelch])
  const cx = size.w / 2, cy = size.h / 2
  const rx = Math.max(240, size.w / 2 - 130), ry = Math.max(200, size.h / 2 - 54)
  const { dots, arcs } = useMemo(() => layoutRing(ring, cx, cy, rx, ry), [ring, cx, cy, rx, ry])
  const dotById = useMemo(() => new Map(dots.map((d) => [d.queue.id, d])), [dots])
  const labelled = useMemo(() => new Set([...dots].sort((a, b) => b.queue.volume7d - a.queue.volume7d).slice(0, LABELLED).map((d) => d.queue.id)), [dots])
  const box = { w: rx * 1.36, h: ry * 1.3 }

  // The hover line: from the hovered item to its source dot
  const [link, setLink] = useState<{ d: string; color: string } | null>(null)
  useEffect(() => {
    if (!hoverItem || !desktop || !stageRef.current) { setLink(null); return }
    const item = view?.items.find((i) => i.id === hoverItem)
    const q = item ? colors.queueOf(item, grouping) : null
    const dot = q ? dotById.get(q.id) : undefined
    const el = stageRef.current.querySelector<HTMLElement>(`[data-focus-item="${CSS.escape(hoverItem)}"]`)
    if (!item || !dot || !el) { setLink(null); return }
    const s = stageRef.current.getBoundingClientRect(), r = el.getBoundingClientRect()
    const left = r.left - s.left, right = r.right - s.left, top = r.top - s.top, bottom = r.bottom - s.top
    const x = dot.x < left ? left : dot.x > right ? right : (left + right) / 2
    const y = dot.x < left || dot.x > right ? (top + bottom) / 2 : dot.y < top ? top : bottom
    setLink({ d: linkPath(x, y, dot.x, dot.y, cx, cy), color: colors.itemColor(item, grouping) })
  }, [hoverItem, view, grouping, colors, dotById, desktop, cx, cy])

  const boardName = useMemo(() => new Map(boards.map((b) => [b.id, b])), [boards])
  const otherBoards = (i: FocusItem) => i.boards.filter((id) => id !== lens).map((id) => boardName.get(id)).filter((b): b is TaskboardView => !!b)
  const createBoard = async (s: { name: string; colorToken?: (typeof STARTERS)[number]['colorToken'] }) => {
    try {
      const b = await api.taskboards.create({ name: s.name, ...(s.colorToken ? { colorToken: s.colorToken } : {}) })
      setBoards((bs) => [...bs, b]); setLens(b.id); setEditing(b)
    } catch (e) { setError(e instanceof Error ? e.message : String(e)) }
  }
  const [newTask, setNewTask] = useState('')
  const [taskNote, setTaskNote] = useState<string | null>(null)
  const addTask = async () => {
    if (!board || !newTask.trim()) return
    try {
      const r = await api.taskboards.addTask(board.id, newTask.trim())
      setNewTask('')
      setTaskNote(r.joinedBy ? null : `Saved to Unsorted: give ${board.name} a project or tag so typed tasks join it.`)
      reload()
    } catch (e) { setError(e instanceof Error ? e.message : String(e)) }
  }

  const zoomed = zoom ? ring?.queues.find((q) => q.id === zoom) ?? null : null
  const hovered = hoverQueue ? dotById.get(hoverQueue) : undefined
  const openItem = (i: FocusItem) => { if (i.lane !== 'skip') setOverlay({ lane: i.lane, itemId: i.id }) }
  /** From the calendar strip: the meeting (or a task's due marker) in its lane, or pinned atop Do if it's in none */
  const openTask = (taskId: string) => {
    const all = view?.items ?? []
    const it = all.find((i) => i.refs.taskId === taskId)
    if (!it) return
    if (it.lane !== 'skip' && lanes.some((l) => l.lane === it.lane && l.items.some((x) => x.id === it.id))) setOverlay({ lane: it.lane, itemId: it.id })
    else setOverlay({ lane: 'do', itemId: it.id, pinned: it })
  }
  const total = lanes.reduce((n, l) => n + l.items.length, 0)

  return (
    <div className="focus-page">
      <div className="focus-toolbar">
        <BoardSwitcher lens={lens} boards={boards} view={view} onLens={setLens} onNew={() => void createBoard({ name: 'New board' })} onEdit={setEditing} />
        <Segmented<FocusGrouping> label="Group sources by" value={grouping} options={GROUPINGS} onChange={setGrouping} />
        <Squelcher squelch={squelch} onChange={setSquelch} />
        <span className="spacer" />
        {view && <span className="muted small" title="Refreshes every minute">{total} in focus · updated {fmtWhen(view.generatedAt)}</span>}
        <Link to="/" className="small">Classic view</Link>
      </div>
      <CalendarStrip tasks={tasks} onSelectTask={openTask} onOpenMeeting={openTask} version={version} zoom={calZoom} anchor={calAnchor} onZoom={setCalZoom} onAnchor={setCalAnchor} />
      {boardsLoaded && boards.length === 0 && <StarterBoards onStart={(st) => void createBoard(st)} />}
      {board && (
        <form className="board-add" onSubmit={(e) => { e.preventDefault(); void addTask() }}>
          <input aria-label={`Add a task to ${board.name}`} placeholder={`Add a task to ${board.name}…`} value={newTask} maxLength={500} onChange={(e) => setNewTask(e.target.value)} />
          {taskNote && <span className="muted small" role="status">{taskNote}</span>}
        </form>
      )}
      {error && <p className="alert small focus-error" role="alert">{error}</p>}
      {desktop && ring && ring.groups.length > 0 && (
        <ul className="focus-legend" aria-label="Group colours">
          {ring.groups.slice(0, 12).map((g) => (
            <li key={g.key}><span className="swatch-dot" style={{ ['--g' as string]: colors.groupColor(g.key) }} aria-hidden="true" />{g.label}</li>
          ))}
          {ring.groups.length > 12 && <li className="muted">+{ring.groups.length - 12} more</li>}
        </ul>
      )}

      <div className={`focus-stage${desktop ? '' : ' compact'}`} ref={stageRef}>
        {desktop && (
          <svg className="focus-ring" width={size.w} height={size.h} role="group" aria-label="Sources">
            <ellipse cx={cx} cy={cy} rx={rx} ry={ry} className="focus-ellipse" />
            {arcs.map((a) => (
              <g key={a.key} className="focus-arc">
                <path d={arcPath(cx, cy, rx + 14, ry + 14, a.a0, a.a1)} style={{ stroke: colors.groupColor(a.key) }} />
                <text x={a.lx} y={a.ly} textAnchor={a.anchor} className="focus-arc-label"><title>{a.full}</title>{a.label}</text>
              </g>
            ))}
            {dots.map((d) => (
              <SourceDot key={d.queue.id} d={d} color={colors.groupColor(d.queue.groupKey)} labelled={labelled.has(d.queue.id)} cx={cx}
                active={zoom === d.queue.id || hoverQueue === d.queue.id || (!!hoverItem && view?.items.find((i) => i.id === hoverItem)?.queues[grouping] === d.queue.id)}
                onHover={(on) => setHoverQueue(on ? d.queue.id : null)} onOpen={() => setZoom(d.queue.id)} />
            ))}
            {hovered && <DotTip d={hovered} cx={cx} groupLabel={colors.groupLabel.get(hovered.queue.groupKey) ?? ''} />}
          </svg>
        )}

        <div className="focus-lanes" style={desktop ? { left: cx - box.w / 2, top: cy - box.h / 2, width: box.w, height: box.h } : undefined}>
          {lanes.map((l) => {
            const meta = LANES.find((x) => x.id === l.lane)!
            return (
              <section key={l.lane} className={`focus-lane lane-${l.lane}`} aria-labelledby={`lane-${l.lane}`}>
                <button id={`lane-${l.lane}`} className="focus-lane-head" onClick={() => setOverlay({ lane: l.lane, itemId: null })} title={`${meta.hint}. Open to work through it.`}>
                  <span className="strong">{meta.label}</span><span className="count">{l.items.length}</span>
                </button>
                <ol className="focus-lane-items">
                  {l.items.slice(0, desktop ? PER_LANE : 50).map((i) => (
                    <li key={i.id}>
                      <button data-focus-item={i.id} className={`focus-item${fresh.has(i.id) ? ' fresh' : ''}${hoverQueue && i.queues[grouping] === hoverQueue ? ' from-hovered' : ''}`}
                        style={{ ['--g' as string]: colors.itemColor(i, grouping) }}
                        title={[colors.itemOrigin(i, grouping), ...i.reasons].filter(Boolean).join(' · ')}
                        onMouseEnter={() => setHoverItem(i.id)} onMouseLeave={() => setHoverItem(null)} onFocus={() => setHoverItem(i.id)} onBlur={() => setHoverItem(null)}
                        onClick={() => openItem(i)}>
                        <span className="focus-item-title">{i.title}</span>
                        <span className="focus-item-meta">
                          {i.reasons[0] && <span className="focus-item-reason">{i.reasons[0]}</span>}
                          {otherBoards(i).length > 0 && (
                            <span className="focus-also" title={`Also on ${otherBoards(i).map((b) => b.name).join(', ')}`}>
                              {otherBoards(i).map((b) => <span key={b.id}><span className="swatch-dot" style={{ ['--g' as string]: tokenColor(b.colorToken) }} aria-hidden="true" />{b.name}</span>)}
                            </span>
                          )}
                        </span>
                      </button>
                    </li>
                  ))}
                </ol>
                {desktop && l.items.length > PER_LANE && <button className="link small focus-more" onClick={() => setOverlay({ lane: l.lane, itemId: null })}>+{l.items.length - PER_LANE} more</button>}
                {l.below > 0 && <span className="muted small focus-below">{l.below} under the squelch</span>}
                {l.items.length === 0 && l.below === 0 && <span className="muted small focus-below">Clear</span>}
              </section>
            )
          })}
        </div>

        {desktop && link && (
          <svg className="focus-links" width={size.w} height={size.h} aria-hidden="true">
            <path d={link.d} style={{ stroke: link.color }} />
          </svg>
        )}

        {zoomed && view && <SourceZoom queue={zoomed} grouping={grouping} items={view.items} colors={colors} onOpen={openItem} onClose={() => setZoom(null)} />}
      </div>

      {view && view.sources.every((s) => s.kind === 'manual') && (
        <p className="muted small focus-empty-note">Connect a mail, chat or calendar account in <Link to="/settings#setup">Settings › Setup</Link> to fill the ring.</p>
      )}

      {editing && (
        <BoardEditor key={editing.id} board={editing} onClose={() => setEditing(null)}
          onSaved={(b) => { setBoards((bs) => bs.map((x) => (x.id === b.id ? b : x))); setEditing(null); reload() }}
          onDeleted={(id) => { setBoards((bs) => bs.filter((x) => x.id !== id)); setEditing(null); if (lens === id) setLens('all'); else reload() }} />
      )}

      {overlay && (
        <FocusOverlay otherBoards={otherBoards} lanes={lanes} lane={overlay.lane} itemId={overlay.itemId} pinned={overlay.pinned} grouping={grouping} colors={colors} tasks={tasks}
          version={version} onChanged={reload} onClose={() => { setOverlay(null); reload() }} />
      )}
    </div>
  )
}

function Squelcher({ squelch, onChange }: { squelch: Squelch; onChange: (s: Squelch) => void }) {
  const dial = (key: keyof Squelch, label: string, hint: string) => (
    <label className="squelch" title={hint}>
      <span className="small">{label}</span>
      <input type="range" min={0} max={0.9} step={0.05} value={squelch[key]} aria-label={`${label} squelch`}
        onChange={(e) => onChange({ ...squelch, [key]: Number(e.target.value) })} />
      <span className="small muted squelch-value">{squelch[key] === 0 ? 'all' : `≥ ${Math.round(squelch[key] * 100)}`}</span>
    </label>
  )
  return (
    <div className="squelches" role="group" aria-label="Squelch">
      {dial('importance', 'Importance', 'Hide items below this importance: who and what matters')}
      {dial('urgency', 'Urgency', 'Hide items below this urgency: how soon it matters')}
    </div>
  )
}

function SourceDot({ d, color, labelled, active, cx, onHover, onOpen }: { d: Dot; color: string; labelled: boolean; active: boolean; cx: number; onHover: (on: boolean) => void; onOpen: () => void }) {
  const q = d.queue
  const recent = (q.lastCheckedAt && Date.now() - Date.parse(q.lastCheckedAt) < 45 * 60_000) || (q.lastAt && Date.now() - Date.parse(q.lastAt) < 86_400_000)
  const ratio = q.volume7d ? Math.min(1, q.signal7d / q.volume7d) : 0
  const ringR = d.r + 3.5
  const circ = 2 * Math.PI * ringR
  const right = d.x >= cx
  const lx = d.x + (right ? 1 : -1) * (d.r + 8)
  return (
    <g className={`focus-dot${recent ? '' : ' stale'}${active ? ' active' : ''}`} style={{ ['--g' as string]: color }} tabIndex={0} role="button"
      aria-label={`${q.label}: ${q.volume7d} this week, ${q.signal7d} worth attention${q.lastCheckedAt ? `, checked ${fmtWhen(q.lastCheckedAt)}` : ''}`}
      onMouseEnter={() => onHover(true)} onMouseLeave={() => onHover(false)} onFocus={() => onHover(true)} onBlur={() => onHover(false)}
      onClick={onOpen} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpen() } }}>
      <circle cx={d.x} cy={d.y} r={d.r} className="dot" />
      {/* How much of this source made it through the filter */}
      {ratio > 0 && <circle cx={d.x} cy={d.y} r={ringR} className="signal" strokeDasharray={`${(circ * ratio).toFixed(1)} ${circ.toFixed(1)}`} transform={`rotate(-90 ${d.x} ${d.y})`} />}
      {labelled && <text x={lx} y={d.y + 4} textAnchor={right ? 'start' : 'end'} className="focus-dot-label">{q.label} <tspan className="n">{q.volume7d}</tspan></text>}
    </g>
  )
}

function DotTip({ d, cx, groupLabel }: { d: Dot; cx: number; groupLabel: string }) {
  const q = d.queue
  const right = d.x >= cx
  const lines = [q.label + (groupLabel && groupLabel !== q.label ? ` · ${groupLabel}` : ''), `${q.volume7d} this week · ${q.signal7d} worth attention`, q.lastCheckedAt ? `Checked ${fmtWhen(q.lastCheckedAt)}` : q.lastAt ? `Latest ${fmtWhen(q.lastAt)}` : '']
  const x = d.x + (right ? -1 : 1) * (d.r + 10)
  return (
    <g className="focus-tip" aria-hidden="true">
      {lines.filter(Boolean).map((t, i) => <text key={i} x={x} y={d.y - 10 + i * 15} textAnchor={right ? 'end' : 'start'} className={i === 0 ? 'strong' : ''}>{t}</text>)}
    </g>
  )
}

function SourceZoom({ queue, grouping, items, colors, onOpen, onClose }: { queue: FocusQueue; grouping: FocusGrouping; items: FocusItem[]; colors: ReturnType<typeof colorsFor>; onOpen: (i: FocusItem) => void; onClose: () => void }) {
  const mine = items.filter((i) => i.queues[grouping] === queue.id).sort((a, b) => (a.lane === 'skip' ? 1 : 0) - (b.lane === 'skip' ? 1 : 0) || b.at.localeCompare(a.at))
  const kept = mine.filter((i) => i.lane !== 'skip').length
  const ref = useRef<HTMLButtonElement>(null)
  useEffect(() => { ref.current?.focus() }, [queue.id])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  return (
    <aside className="focus-zoom" aria-label={`Everything from ${queue.label}`} style={{ ['--g' as string]: colors.groupColor(queue.groupKey) }}>
      <header>
        <span className="swatch-dot" aria-hidden="true" />
        <div className="focus-zoom-title">
          <span className="strong">{queue.label}</span>
          <span className="muted small">{colors.groupLabel.get(queue.groupKey)} · {queue.volume7d} this week · {kept} in your lanes{queue.lastCheckedAt ? ` · checked ${fmtWhen(queue.lastCheckedAt)}` : ''}</span>
        </div>
        <button ref={ref} className="icon" aria-label="Close source" onClick={onClose}>✕</button>
      </header>
      <ol>
        {mine.map((i) => (
          <li key={i.id} className={i.lane === 'skip' ? 'filtered' : 'signal'}>
            <button disabled={i.lane === 'skip'} onClick={() => onOpen(i)}>
              <span className="focus-zoom-lane">{LANE_LABEL[i.lane]}</span>
              <span className="focus-zoom-text">
                <span className="truncate">{i.title}</span>
                <span className="muted small">{i.reasons.join(' · ')} · {fmtWhen(i.at)}</span>
              </span>
            </button>
          </li>
        ))}
        {mine.length === 0 && <li className="muted small">Nothing recent from this source.</li>}
      </ol>
    </aside>
  )
}

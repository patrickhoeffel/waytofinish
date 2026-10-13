import { useEffect, useMemo, useRef, useState } from 'react'
import type { CommitmentView, FocusGrouping, FocusItem, TaskboardView } from '@weftotum/schema'
import { TaskView } from '../Workspace'
import { fmtWhen } from '../time'
import { LANES, type Lane, type LaneView, type colorsFor } from './model'

const typing = (el: EventTarget | null) => el instanceof HTMLElement && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))

/**
 * Focus Overlay: one lane full size. The lane's order is frozen while it is open (new arrivals wait
 * behind a "+N new" pill) so nothing moves under you; the right side is the workspace for the
 * selected item. ‹ › and the arrow keys move between lanes; ↑ ↓ (or j k) between items; Esc closes.
 */
export function FocusOverlay(p: {
  lanes: LaneView[]
  lane: Lane
  itemId: string | null
  grouping: FocusGrouping
  colors: ReturnType<typeof colorsFor>
  tasks: CommitmentView[]
  version: number
  onChanged: () => void
  onClose: () => void
  /** The other Taskboards an item is on, for its "also on" note */
  otherBoards?: (i: FocusItem) => TaskboardView[]
  /** Opened from the calendar strip for something in no lane: shown first in this lane until you switch */
  pinned?: FocusItem | undefined
}) {
  const [lane, setLane] = useState<Lane>(p.lane)
  const live = p.lanes.find((l) => l.lane === lane)?.items ?? []
  // The frozen list for this lane; refreshed only when you ask (the "+N new" pill) or switch lanes
  const [frozen, setFrozen] = useState<FocusItem[]>(() => (p.pinned ? [p.pinned, ...live.filter((i) => i.id !== p.pinned!.id)] : live))
  const [selected, setSelected] = useState<string | null>(p.itemId ?? live[0]?.id ?? null)
  const listRef = useRef<HTMLOListElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)

  const switchLane = (next: Lane) => {
    const items = p.lanes.find((l) => l.lane === next)?.items ?? []
    setLane(next); setFrozen(items); setSelected(items[0]?.id ?? null)
  }
  const liveIds = useMemo(() => new Set(live.map((i) => i.id)), [live])
  const fresh = live.filter((i) => !frozen.some((f) => f.id === i.id)).length
  const idx = frozen.findIndex((i) => i.id === selected)
  const laneIdx = LANES.findIndex((l) => l.id === lane)
  const prevLane = LANES[laneIdx - 1], nextLane = LANES[laneIdx + 1]
  const item = frozen[idx]

  useEffect(() => { closeRef.current?.focus() }, [])
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>('[aria-current="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [selected])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { if (typing(e.target)) (e.target as HTMLElement).blur(); else p.onClose(); return }
      if (typing(e.target) || e.metaKey || e.ctrlKey || e.altKey) return
      const move = (d: number) => { const n = frozen[Math.max(0, Math.min(frozen.length - 1, idx + d))]; if (n) setSelected(n.id) }
      if (e.key === 'ArrowLeft' && prevLane) { e.preventDefault(); switchLane(prevLane.id) }
      else if (e.key === 'ArrowRight' && nextLane) { e.preventDefault(); switchLane(nextLane.id) }
      else if (e.key === 'ArrowDown' || e.key === 'j') { e.preventDefault(); move(1) }
      else if (e.key === 'ArrowUp' || e.key === 'k') { e.preventDefault(); move(-1) }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const meta = LANES[laneIdx]!
  return (
    <>
    {/* The page stays visible, dimmed, around the sheet; clicking it closes Focus like Esc */}
    <div className="focus-backdrop" aria-hidden="true" onClick={p.onClose} />
    <div className="focus-overlay" role="dialog" aria-modal="true" aria-label={`Focus: ${meta.label}`}>
      <button className="focus-nav prev" aria-label={prevLane ? `Previous lane: ${prevLane.label}` : 'No previous lane'} disabled={!prevLane} onClick={() => prevLane && switchLane(prevLane.id)}>‹</button>
      <div className="focus-sheet">
        <header className="focus-sheet-head">
          <h2>{meta.label} <span className="muted small">{meta.hint}</span></h2>
          <span className="muted small">{frozen.length ? `${idx + 1} of ${frozen.length}` : 'Empty'}</span>
          {fresh > 0 && <button className="pill small focus-new" onClick={() => { setFrozen(live); if (!selected) setSelected(live[0]?.id ?? null) }}>+{fresh} new</button>}
          <span className="spacer" />
          <span className="focus-lane-dots" aria-hidden="true">{LANES.map((l) => <span key={l.id} className={l.id === lane ? 'on' : ''} />)}</span>
          <button ref={closeRef} className="icon" aria-label="Close focus" onClick={p.onClose}>✕</button>
        </header>
        <div className="focus-sheet-body">
          <ol className="focus-list" ref={listRef} aria-label={`${meta.label} items`}>
            {frozen.map((i) => {
              const gone = !liveIds.has(i.id)
              const origin = p.colors.itemOrigin(i, p.grouping)
              return (
                <li key={i.id}>
                  <button className={`focus-row${gone ? ' gone' : ''}`} aria-current={i.id === selected ? 'true' : undefined}
                    style={{ ['--g' as string]: p.colors.itemColor(i, p.grouping) }} onClick={() => setSelected(i.id)}>
                    <span className="focus-row-title">{i.title}</span>
                    <span className="focus-row-meta">
                      {origin && <span className="origin"><span className="swatch-dot" aria-hidden="true" />{origin}</span>}
                      {i.reasons[0] && <span>{i.reasons[0]}</span>}
                      {(p.otherBoards?.(i).length ?? 0) > 0 && <span>Also on {p.otherBoards!(i).map((b) => b.name).join(', ')}</span>}
                      <span className="muted">{gone ? 'Done' : fmtWhen(i.due ?? i.at)}</span>
                    </span>
                  </button>
                </li>
              )
            })}
            {frozen.length === 0 && <li className="muted small focus-empty">Nothing here. {nextLane ? `Next: ${nextLane.label} ›` : 'All clear.'}</li>}
          </ol>
          <div className="focus-work panel">
            <div className="panel-body">
              {item ? (
                <TaskView mode="task" onMode={() => {}} taskId={item.refs.taskId ?? null} messageId={item.refs.taskId ? null : item.refs.messageId ?? null}
                  onSelectTask={() => {}} tasks={p.tasks} intent={null} pomodoro={null} onPomodoro={() => {}} version={p.version} onChanged={p.onChanged} />
              ) : <p className="muted empty">Pick an item on the left.</p>}
            </div>
          </div>
        </div>
      </div>
      <button className="focus-nav next" aria-label={nextLane ? `Next lane: ${nextLane.label}` : 'No next lane'} disabled={!nextLane} onClick={() => nextLane && switchLane(nextLane.id)}>›</button>
    </div>
    </>
  )
}

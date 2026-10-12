import { useCallback, useRef, useState, type KeyboardEvent, type PointerEvent, type RefObject } from 'react'

/** Column widths as percentages of the row: sources, tasks, workspace. */
export type Widths = [number, number, number]
export const DEFAULT_WIDTHS: Widths = [30, 40, 30]
const MIN: Widths = [15, 30, 18]
const KEY = 'weftotum.columns'

export function useColumnWidths(): [Widths, (w: Widths) => void] {
  const [w, setW] = useState<Widths>(() => {
    try {
      const v = JSON.parse(localStorage.getItem(KEY) ?? 'null') as unknown
      if (Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === 'number') && Math.abs((v[0] as number) + (v[1] as number) + (v[2] as number) - 100) < 0.5) return v as Widths
    } catch { /* ignore */ }
    return DEFAULT_WIDTHS
  })
  const set = useCallback((next: Widths) => {
    setW(next)
    try { localStorage.setItem(KEY, JSON.stringify(next)) } catch { /* convenience only */ }
  }, [])
  return [w, set]
}

/**
 * Moves the boundary between column `index` and `index + 1` to `pct` (from the row's left edge),
 * changing only those two columns and respecting both minimums.
 */
export function moveBoundary(w: Widths, index: 0 | 1, pct: number): Widths {
  const left = index === 0 ? 0 : w[0]
  const pair = w[index] + w[index + 1]!
  const a = Math.min(Math.max(pct - left, MIN[index]), pair - MIN[index + 1]!)
  const next = [...w] as Widths
  next[index] = Math.round(a * 10) / 10
  next[index + 1] = Math.round((pair - a) * 10) / 10
  return next
}

/**
 * Draggable divider between two columns. Pointer drag, arrow keys (Shift for bigger steps),
 * Home/End to the limits, double-click to restore the default layout.
 */
export function ColumnSplitter({ index, widths, onChange, container, label }: {
  index: 0 | 1
  widths: Widths
  onChange: (w: Widths) => void
  container: RefObject<HTMLDivElement | null>
  label: string
}) {
  const dragging = useRef(false)
  const [active, setActive] = useState(false)
  const at = index === 0 ? widths[0] : widths[0] + widths[1]
  const pctFromEvent = (e: PointerEvent) => {
    const r = container.current?.getBoundingClientRect()
    return r ? ((e.clientX - r.left) / r.width) * 100 : at
  }
  const down = (e: PointerEvent<HTMLDivElement>) => {
    dragging.current = true
    setActive(true)
    e.currentTarget.setPointerCapture(e.pointerId)
    document.body.classList.add('resizing')
  }
  const move = (e: PointerEvent<HTMLDivElement>) => { if (dragging.current) onChange(moveBoundary(widths, index, pctFromEvent(e))) }
  const up = (e: PointerEvent<HTMLDivElement>) => {
    dragging.current = false
    setActive(false)
    e.currentTarget.releasePointerCapture(e.pointerId)
    document.body.classList.remove('resizing')
  }
  const key = (e: KeyboardEvent) => {
    const step = e.shiftKey ? 5 : 1
    const map: Record<string, number> = { ArrowLeft: at - step, ArrowRight: at + step, Home: -Infinity, End: Infinity }
    const target = map[e.key]
    if (target === undefined) return
    e.preventDefault()
    onChange(moveBoundary(widths, index, target))
  }
  const min = index === 0 ? MIN[0] : widths[0] + MIN[1]
  const max = index === 0 ? widths[0] + widths[1] - MIN[1] : 100 - MIN[2]
  return (
    <div
      className={`splitter${active ? ' active' : ''}`}
      style={{ left: `${at}%` }}
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={Math.round(at)}
      aria-valuemin={Math.round(min)}
      aria-valuemax={Math.round(max)}
      tabIndex={0}
      title="Drag to resize · double-click to reset"
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
      onKeyDown={key}
      onDoubleClick={() => onChange(DEFAULT_WIDTHS)}
    />
  )
}

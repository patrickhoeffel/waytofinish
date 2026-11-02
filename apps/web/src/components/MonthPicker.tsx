import { useEffect, useMemo, useRef, useState } from 'react'
import type { CalendarEvent, CommitmentView } from '@weftotum/schema'
import { api } from '../api'
import { Icon } from './Icon'
import { addDays } from './period'
import { atDate, fmt, parts, startOfDay, weekday, zonedTime } from './zone'

const instant = (iso: string) => (/^\d{4}-\d{2}-\d{2}$/.test(iso) ? atDate(iso) : new Date(iso))
/** "2026-10-31" in the display zone: the key a day's items are filed under */
const keyOf = (d: Date) => { const p = parts(d); return `${p.y}-${String(p.m).padStart(2, '0')}-${String(p.d).padStart(2, '0')}` }
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
/** Sunday-first, as US wall calendars are */
const startOfCalendarWeek = (d: Date) => addDays(startOfDay(d), -weekday(d))

type DayItems = { events: CalendarEvent[]; due: CommitmentView[] }

/**
 * The month at a glance, from the calendar button beside the date: six Sunday-first weeks, a dot
 * per meeting and a tick for tasks due, and the hovered (or focused) day's items underneath. Picking
 * a day moves the strip and the task list there. Arrow keys move by day and week, Page Up / Page
 * Down by month, Escape closes.
 */
export function MonthPicker({ anchor, tasks, onPick }: { anchor: Date; tasks: CommitmentView[]; onPick: (d: Date) => void }) {
  const [open, setOpen] = useState(false)
  const [month, setMonth] = useState(() => { const p = parts(anchor); return { y: p.y, m: p.m } })
  const [events, setEvents] = useState<CalendarEvent[] | null>(null)
  const [focus, setFocus] = useState<string>(keyOf(anchor))
  const ref = useRef<HTMLSpanElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const grid = useRef<HTMLDivElement>(null)
  /** Set when the keyboard moved the focused day, so the button for it takes focus (hover doesn't) */
  const byKeys = useRef(false)

  // Opening shows the month of the day on screen
  useEffect(() => {
    if (!open) return
    const p = parts(anchor)
    setMonth({ y: p.y, m: p.m }); setFocus(keyOf(anchor)); byKeys.current = true
  }, [open])

  useEffect(() => {
    if (!open) return
    const away = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false) }
    document.addEventListener('mousedown', away)
    return () => document.removeEventListener('mousedown', away)
  }, [open])

  const first = zonedTime(month.y, month.m, 1)
  const gridStart = startOfCalendarWeek(first)
  const cells = useMemo(() => Array.from({ length: 42 }, (_, i) => addDays(gridStart, i)), [gridStart.getTime()])
  const gridEnd = addDays(gridStart, 42)

  useEffect(() => {
    if (!open) return
    setEvents(null)
    let live = true
    api.calendar.events(gridStart, gridEnd).then((w) => { if (live) setEvents(w.events) }, () => { if (live) setEvents([]) })
    return () => { live = false }
  }, [open, gridStart.getTime()])

  // Every item filed under each day it touches (multi-day events on each of their days)
  const byDay = useMemo(() => {
    const m = new Map<string, DayItems>()
    const at = (k: string) => { let v = m.get(k); if (!v) m.set(k, (v = { events: [], due: [] })); return v }
    for (const e of events ?? []) {
      const s = instant(e.start), end = instant(e.end)
      for (let d = startOfDay(s); d < end || keyOf(d) === keyOf(s); d = addDays(d, 1)) {
        at(keyOf(d)).events.push(e)
        if (d.getTime() > gridEnd.getTime()) break
      }
    }
    for (const t of tasks) if (t.kind !== 'meeting' && t.dueAt && t.status !== 'done') at(keyOf(instant(t.dueAt))).due.push(t)
    return m
  }, [events, tasks])

  // Keep keyboard focus on the focused day as it moves (also across months)
  useEffect(() => {
    if (!open || !byKeys.current) return
    byKeys.current = false
    grid.current?.querySelector<HTMLButtonElement>(`[data-day="${focus}"]`)?.focus()
  }, [focus, open, month.y, month.m])

  const shiftMonth = (n: number) => setMonth(({ y, m }) => { const d = new Date(Date.UTC(y, m - 1 + n, 1)); return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1 } })
  /** Moves the focused day by days, or by months (the same day, or the month's last) */
  const moveFocus = (days: number, months = 0) => {
    const [y, m, d] = focus.split('-').map(Number) as [number, number, number]
    const last = new Date(Date.UTC(y, m - 1 + months + 1, 0)).getUTCDate()
    const next = zonedTime(y, m + months, Math.min(d, last) + days, 12)
    const p = parts(next)
    if (p.m !== month.m || p.y !== month.y) setMonth({ y: p.y, m: p.m })
    byKeys.current = true
    setFocus(keyOf(next))
  }
  const onKey = (e: React.KeyboardEvent) => {
    const step: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }
    if (e.key in step) { e.preventDefault(); moveFocus(step[e.key]!) }
    else if (e.key === 'PageUp' || e.key === 'PageDown') { e.preventDefault(); moveFocus(0, e.key === 'PageUp' ? -1 : 1) }
    else if (e.key === 'Escape') { e.preventDefault(); setOpen(false); button.current?.focus() }
  }
  const pick = (d: Date) => { onPick(d); setOpen(false); button.current?.focus() }

  const today = keyOf(new Date())
  const shown = keyOf(anchor)
  const peek = byDay.get(focus)
  const [fy, fm, fd] = focus.split('-').map(Number) as [number, number, number]
  const time = (iso: string) => fmt(new Date(iso), { hour: 'numeric', minute: '2-digit' })

  return (
    <span className="menu-anchor month-picker" ref={ref}>
      <button ref={button} className="icon" aria-label="Month view: pick a date" aria-expanded={open} aria-haspopup="dialog" title="Month view" onClick={() => setOpen(!open)} data-testid="month-view">
        <Icon name="calendar" size={14} />
      </button>
      {open && (
        <div className="month-pop card" role="dialog" aria-label="Month view" onKeyDown={onKey}>
          <div className="month-head">
            <button className="icon" aria-label="Previous month" onClick={() => shiftMonth(-1)}>‹</button>
            <strong aria-live="polite">{fmt(zonedTime(month.y, month.m, 15, 12), { month: 'long', year: 'numeric' })}</strong>
            <button className="icon" aria-label="Next month" onClick={() => shiftMonth(1)}>›</button>
          </div>
          <div className="month-grid" role="grid" ref={grid} aria-busy={events === null}>
            {WEEKDAYS.map((w) => <span key={w} className="month-dow small muted" role="columnheader">{w.slice(0, 2)}</span>)}
            {cells.map((d) => {
              const k = keyOf(d)
              const p = parts(d)
              const items = byDay.get(k)
              const meetings = items?.events.length ?? 0
              const dueCount = items?.due.length ?? 0
              const label = [fmt(d, { weekday: 'long', month: 'long', day: 'numeric' }), meetings ? `${meetings} event${meetings === 1 ? '' : 's'}` : null, dueCount ? `${dueCount} due` : null].filter(Boolean).join(', ')
              return (
                <button
                  key={k} data-day={k} role="gridcell" aria-label={label} aria-current={k === today ? 'date' : undefined} aria-selected={k === shown}
                  tabIndex={k === focus ? 0 : -1}
                  className={['month-day', p.m !== month.m ? 'outside' : '', k === today ? 'today' : '', k === shown ? 'shown' : ''].filter(Boolean).join(' ')}
                  onClick={() => pick(d)} onMouseEnter={() => setFocus(k)} onFocus={() => setFocus(k)}
                >
                  <span className="month-num">{p.d}</span>
                  <span className="month-marks" aria-hidden="true">
                    {Array.from({ length: Math.min(3, meetings) }, (_, i) => <i key={i} className="mark-event" />)}
                    {dueCount > 0 && <i className="mark-due" />}
                  </span>
                </button>
              )
            })}
          </div>
          <div className="month-peek small" aria-live="polite">
            <div className="strong">{fmt(zonedTime(fy, fm, fd, 12), { weekday: 'long', month: 'short', day: 'numeric' })}</div>
            {events === null ? <div className="muted">Loading…</div>
              : !peek || (!peek.events.length && !peek.due.length) ? <div className="muted">Nothing scheduled</div>
              : (
                <ul>
                  {peek.events.slice(0, 5).map((e) => <li key={e.id + e.start}><span className="muted">{e.allDay ? 'All day' : time(e.start)}</span> {e.title}</li>)}
                  {peek.due.slice(0, 3).map((t) => <li key={t.id}><span className="muted">Due</span> {t.title}</li>)}
                  {peek.events.length + peek.due.length > 8 && <li className="muted">and {peek.events.length + peek.due.length - 8} more</li>}
                </ul>
              )}
          </div>
          <div className="month-foot">
            <button className="small" onClick={() => pick(new Date())}>Today</button>
            <span className="muted small"><i className="mark-event" /> event <i className="mark-due" /> task due</span>
          </div>
        </div>
      )}
    </span>
  )
}

import { useEffect, useRef, useState } from 'react'
import { api } from '../../api'
import { Icon } from '../Icon'
import { fmt, parts, weekday, zonedTime } from '../zone'

/** Close of business: 5 PM, in the display zone */
const COB = 17

/** The day in the display zone, as y/m/d, n days from now */
const dayFromNow = (n: number) => { const p = parts(new Date()); return { y: p.y, m: p.m, d: p.d + n } }
const cob = (n: number) => { const { y, m, d } = dayFromNow(n); return zonedTime(y, m, d, COB) }

/**
 * Presets for a task with no due date, by the time of day: before noon, the end of today is still
 * realistic; after noon, the end of tomorrow. COB Friday is the coming Friday (next week's when
 * today is Friday, since "today" covers this one).
 */
export function presets(now = new Date()): { label: string; at: Date }[] {
  const morning = parts(now).h < 12
  const wd = weekday(now)
  const toFriday = wd === 5 ? 7 : (5 - wd + 7) % 7
  return [
    morning ? { label: 'COB today', at: cob(0) } : { label: 'COB tomorrow', at: cob(1) },
    { label: 'COB Friday', at: cob(toFriday) },
  ]
}

/**
 * A one-click due date for an undated task: presets, or a date (saved the moment it's picked, at
 * 5 PM unless the time beside it says otherwise). No Save button: picking is setting.
 */
export function QuickDue({ taskId, title, onSet }: { taskId: string; title: string; onSet: () => void }) {
  const [open, setOpen] = useState(false)
  const [time, setTime] = useState('17:00')
  const [day, setDay] = useState('')
  const [busy, setBusy] = useState(false)
  const ref = useRef<HTMLSpanElement>(null)

  useEffect(() => {
    if (!open) return
    const away = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false) }
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', away); document.addEventListener('keydown', esc)
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', esc) }
  }, [open])

  const set = async (at: Date) => {
    setBusy(true)
    try { await api.commitments.update(taskId, { dueAt: at.toISOString() }); setOpen(false); onSet() } finally { setBusy(false) }
  }
  const fromInputs = (d: string, t: string) => {
    if (!d) return
    const [y, m, dd] = d.split('-').map(Number) as [number, number, number]
    const [h, mi] = (t || '17:00').split(':').map(Number) as [number, number]
    void set(zonedTime(y, m, dd, h, mi))
  }

  return (
    <span className="menu-anchor quick-due" ref={ref}>
      <button className="icon" aria-label={`Set a due date for ${title}`} aria-expanded={open} title="Set a due date" onClick={() => setOpen(!open)}>
        <Icon name="calendar" size={14} />
      </button>
      {open && (
        <span className="menu quick-due-menu" role="group" aria-label={`Due date for ${title}`}>
          {presets().map((p) => (
            <button key={p.label} disabled={busy} onClick={() => void set(p.at)}>
              <span className="strong">{p.label}</span>
              <span className="muted small">{fmt(p.at, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</span>
            </button>
          ))}
          <span className="quick-due-pick">
            <label className="small muted" htmlFor={`due-${taskId}`}>Pick a date</label>
            <span className="row">
              <input id={`due-${taskId}`} type="date" value={day} disabled={busy} onChange={(e) => { setDay(e.target.value); fromInputs(e.target.value, time) }} />
              <input type="time" aria-label="Time" value={time} disabled={busy} onChange={(e) => { setTime(e.target.value); if (day) fromInputs(day, e.target.value) }} />
            </span>
            <span className="muted small">Saved as soon as you pick a date</span>
          </span>
        </span>
      )}
    </span>
  )
}

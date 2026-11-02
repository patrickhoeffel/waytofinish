import { useEffect, useMemo, useRef, useState } from 'react'
import type { CalendarEvent, CalendarWindow, CommitmentView } from '@weftotum/schema'
import { Link } from 'react-router'
import { api } from '../api'
import { Icon } from './Icon'
import { Segmented } from './Segmented'
import { MonthPicker } from './MonthPicker'
import { useDragScroll } from './dragScroll'

import { addDays, periodOf, type Zoom } from './period'
import { atDate, fmt, hourOf, zoneAbbr } from './zone'
const PX_PER_HOUR: Record<Zoom, number> = { day: 96, week: 10, workweek: 14 }
const LANE = 26
const MAX_LANES = 3

const hm = (d: Date) => fmt(d, { hour: 'numeric', minute: '2-digit' })

/** All-day events carry a calendar date; place them at local midnight. */
const instant = (iso: string) => (/^\d{4}-\d{2}-\d{2}$/.test(iso) ? atDate(iso) : new Date(iso))

/** Greedy lane packing so overlapping events stack instead of covering each other. */
function packLanes(events: CalendarEvent[]) {
  const ends: number[] = []
  return events.map((e) => {
    const s = instant(e.start).getTime()
    let lane = ends.findIndex((end) => end <= s)
    if (lane === -1) { lane = ends.length; ends.push(0) }
    ends[lane] = instant(e.end).getTime()
    return { e, lane }
  })
}

/**
 * The calendar strip across the top of the app: a horizontally scrolling timeline of the day or week,
 * with events from every connected Google Calendar, task due times as markers, and a now line.
 */
export function CalendarStrip({ tasks, onSelectTask, onOpenMeeting, version, zoom, anchor, onZoom, onAnchor }: {
  tasks: CommitmentView[]
  onSelectTask: (id: string) => void
  /** A meeting with a task: shown in the task list, where prep and follow-ups are added */
  onOpenMeeting: (taskId: string) => void
  version: number
  /** The period is owned by the page: the task list shows the same period */
  zoom: Zoom
  anchor: Date
  onZoom: (z: Zoom) => void
  onAnchor: (d: Date) => void
}) {
  const [data, setData] = useState<CalendarWindow | null>(null)
  const [open, setOpen] = useState<CalendarEvent | null>(null)
  const [collapsed, setCollapsed] = useState(() => { try { return localStorage.getItem('weftotum.calhidden') === '1' } catch { return false } })
  const scroller = useRef<HTMLDivElement>(null)

  // Grab the strip and drag to pan through the day or week
  useDragScroll(scroller, !collapsed)

  const { from, to, days, step: stepDays } = periodOf(zoom, anchor)
  const px = PX_PER_HOUR[zoom]
  const width = days * 24 * px
  const x = (d: Date) => ((d.getTime() - from.getTime()) / 3_600_000) * px

  useEffect(() => {
    api.calendar.events(from, to).then(setData, () => setData({ events: [], errors: [{ account: '', error: 'Could not load the calendar' }], connected: 0 }))
  }, [from.getTime(), zoom, version])
  useEffect(() => setData(null), [from.getTime(), zoom])

  // Scroll to now (or the start of the working day) whenever the window changes
  useEffect(() => {
    const el = scroller.current
    if (!el) return
    const now = new Date()
    const focus = now >= from && now < to ? now : new Date(from.getTime() + 8 * 3_600_000)
    el.scrollLeft = Math.max(0, x(focus) - el.clientWidth / 3)
  }, [data, zoom])

  const timed = useMemo(() => packLanes((data?.events ?? []).filter((e) => !e.allDay)), [data])
  const allDay = (data?.events ?? []).filter((e) => e.allDay)
  const due = tasks.filter((t) => t.kind !== 'meeting' && t.dueAt && instant(t.dueAt) >= from && instant(t.dueAt) < to)
  const lanes = Math.min(MAX_LANES, Math.max(1, ...timed.map((t) => t.lane + 1)))
  const now = new Date()

  // Meetings on your task list open there; anything else (shared calendars, all-day) shows its details
  const pick = (e: CalendarEvent) => {
    const id = e.taskId ?? tasks.find((t) => t.kind === 'meeting' && t.meetingId === e.id)?.id
    if (id) { setOpen(null); onOpenMeeting(id) } else setOpen(e)
  }

  const toggle = () => { const v = !collapsed; setCollapsed(v); try { localStorage.setItem('weftotum.calhidden', v ? '1' : '0') } catch { /* convenience */ } }
  const step = (n: number) => onAnchor(addDays(anchor, n * stepDays))
  const title = zoom === 'day'
    ? fmt(from, { weekday: 'long', month: 'short', day: 'numeric' })
    : `${fmt(from, { month: 'short', day: 'numeric' })} – ${fmt(addDays(to, -1), { month: 'short', day: 'numeric' })}`

  return (
    <section className={`calstrip${collapsed ? ' collapsed' : ''}`} aria-label="Calendar">
      <div className="cal-head">
        <button className="disclose" aria-expanded={!collapsed} aria-label={collapsed ? 'Show calendar' : 'Hide calendar'} onClick={toggle}>{collapsed ? '▸' : '▾'}</button>
        <strong>{title}</strong>
        <MonthPicker anchor={anchor} tasks={tasks} onPick={onAnchor} />
        <span className="small muted" title="Times are shown in this zone">{zoneAbbr(from)}</span>
        <span className="row">
          <button className="icon" aria-label="Previous" onClick={() => step(-1)}>‹</button>
          <button onClick={() => onAnchor(new Date())}>Today</button>
          <button className="icon" aria-label="Next" onClick={() => step(1)}>›</button>
        </span>
        <Segmented label="Calendar range" value={zoom} options={[{ value: 'day', label: 'Day' }, { value: 'week', label: 'Week' }, { value: 'workweek', label: 'Work Week' }]} onChange={onZoom} />
        <span className="spacer" />
        {/* Calendars that need to sign in again: one link, not a line of errors */}
        {(() => {
          const signIn = data?.errors.filter((e) => /sign in again/i.test(e.error)) ?? []
          return signIn.length > 0 && (
            <Link className="small alert truncate" to="/settings#setup" title={signIn.map((e) => e.account).join(', ')}>
              {signIn.length === 1 ? `${signIn[0]!.account} needs to sign in again` : `${signIn.length} calendars need to sign in again`} · showing saved events
            </Link>
          )
        })()}
        {data?.errors.filter((e) => !/sign in again/i.test(e.error)).map((e) => <span key={e.account} className="small alert truncate" title={e.error}>{e.account ? `${e.account}: ` : ''}{e.error}</span>)}
        {!data && <span className="small muted" role="status">Loading calendar…</span>}
        {data && data.connected === 0 && <Link className="small" to="/settings#setup">Connect Google Calendar</Link>}
      </div>

      {!collapsed && (
        <div className="cal-scroll" ref={scroller}>
          <div className="cal-canvas" style={{ width, height: 18 + (allDay.length ? 22 : 0) + lanes * LANE + 8 }}>
            {/* hour / day ticks */}
            {Array.from({ length: days * 24 }, (_, h) => {
              const t = new Date(from.getTime() + h * 3_600_000)
              const hour = hourOf(t)
              const isDay = hour === 0
              if (zoom !== 'day' && hour % 6 !== 0) return null
              const label = zoom === 'day' ? (h % 1 === 0 ? fmt(t, { hour: 'numeric' }) : '') : isDay ? fmt(t, { weekday: 'short', day: 'numeric' }) : hour === 12 ? 'noon' : ''
              return (
                <div key={h} className={`tick${isDay ? ' day' : ''}`} style={{ left: h * px }}>
                  {label && <span className={`tick-label${isDay && zoom !== 'day' ? ' strong' : ''}`}>{label}</span>}
                </div>
              )
            })}

            {/* all-day row */}
            {allDay.map((e) => {
              const s = Math.max(0, x(instant(e.start)))
              const w = Math.min(width, x(instant(e.end))) - s
              return (
                <button key={e.id} className={`cal-event allday${e.calendar.owned === false ? ' others' : ''}`} style={{ left: s, width: Math.max(w - 2, 40), top: 18, borderLeftColor: e.calendar.color ?? undefined }} onClick={() => pick(e)} title={e.title}>
                  <span className="truncate">{e.title}</span>
                </button>
              )
            })}

            {/* timed events */}
            {timed.map(({ e, lane }) => {
              const s = x(instant(e.start))
              const w = Math.max(x(instant(e.end)) - s, 6)
              const top = 18 + (allDay.length ? 22 : 0) + Math.min(lane, MAX_LANES - 1) * LANE
              return (
                <button key={e.id} className={`cal-event${e.response === 'needsAction' ? ' pending' : ''}${e.response === 'tentative' ? ' tentative' : ''}${e.calendar.owned === false ? ' others' : ''}`}
                  style={{ left: s, width: w - 2, top, borderLeftColor: e.calendar.color ?? undefined }}
                  onClick={() => pick(e)} title={`${e.title} · ${hm(instant(e.start))}–${hm(instant(e.end))}${e.taskId ? ' · open in Commitments' : ''}`}>
                  <span className="truncate">{w > 60 && zoom === 'day' ? `${hm(instant(e.start))} ` : ''}{e.title}</span>
                </button>
              )
            })}

            {/* task due markers */}
            {due.map((t) => (
              <button key={t.id} className="due-mark" style={{ left: x(instant(t.dueAt!)) - 6 }} onClick={() => onSelectTask(t.id)} aria-label={`Task due: ${t.title}`} title={`Due: ${t.title}`} />
            ))}

            {now >= from && now < to && <div className="now-line" style={{ left: x(now) }} aria-hidden="true" />}
          </div>
        </div>
      )}

      {open && (
        <div className="cal-pop card" role="dialog" aria-label={open.title}>
          <div className="row between">
            <strong>{open.title}</strong>
            <button className="icon" aria-label="Close" onClick={() => setOpen(null)}><Icon name="x" size={12} /></button>
          </div>
          <div className="small muted">
            {open.allDay ? 'All day' : `${fmt(instant(open.start), { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })} – ${hm(instant(open.end))} ${zoneAbbr(instant(open.start))}`}
          </div>
          {open.location && <div className="small">{open.location}</div>}
          <div className="small muted">{open.calendar.name}{open.calendar.name !== open.calendar.account ? ` · ${open.calendar.account}` : ''}{open.attendees > 1 ? ` · ${open.attendees} people` : ''}</div>
          {open.calendar.owned === false && <div className="small muted">On a calendar shared with you, so it is not on your task list.</div>}
          {open.response === 'needsAction' && open.calendar.owned !== false && <div className="small alert">You haven't responded to this invite.</div>}
          <div className="row wrap">
            {open.meetUrl && <a className="small" href={open.meetUrl} target="_blank" rel="noreferrer">Join video call</a>}
            {open.url && <a className="small" href={open.url} target="_blank" rel="noreferrer">Open in Google Calendar</a>}
          </div>
        </div>
      )}
    </section>
  )
}

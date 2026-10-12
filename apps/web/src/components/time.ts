import { addDays, fmt, parts, sameDay, startOfDay, weekday, zoneAbbr, zonedTime } from './zone'

const clock = (d: Date) => fmt(d, { hour: 'numeric', minute: '2-digit' })

/** "today 12:00 PM MDT", "tomorrow 9:00 AM MDT", "Thu, Oct 9 3:00 PM MDT" — in the display zone. */
export const fmtWhen = (iso: string | null | undefined, opts: { zone?: boolean } = { zone: true }) => {
  if (!iso) return ''
  const d = new Date(iso)
  const now = new Date()
  const time = `${clock(d)}${opts.zone ? ` ${zoneAbbr(d)}` : ''}`
  if (sameDay(d, now)) return `today ${time}`
  if (sameDay(d, addDays(now, 1))) return `tomorrow ${time}`
  if (sameDay(d, addDays(now, -1))) return `yesterday ${time}`
  const o: Intl.DateTimeFormatOptions = { weekday: 'short', month: 'short', day: 'numeric' }
  if (parts(d).y !== parts(now).y) o.year = 'numeric'
  return `${fmt(d, o)} ${time}`
}

export const isOverdue = (iso: string | null | undefined) => !!iso && new Date(iso).getTime() < Date.now()

/** <input type="datetime-local"> holds wall-clock time with no zone; it is read and written in the display zone. */
export const toLocalInput = (iso: string | null | undefined) => {
  if (!iso) return ''
  const p = parts(new Date(iso))
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${p.y}-${pad(p.m)}-${pad(p.d)}T${pad(p.h)}:${pad(p.mi)}`
}
export const fromLocalInput = (v: string) => {
  if (!v) return null
  const [date, time] = v.split('T')
  const [y, m, d] = date!.split('-').map(Number)
  const [h, mi] = (time ?? '00:00').split(':').map(Number)
  return zonedTime(y!, m!, d!, h!, mi!).toISOString()
}

/** "Move to later" choices, in the display zone. */
export function laterOptions(now = new Date()) {
  const nineAm = (d: Date) => { const p = parts(d); return zonedTime(p.y, p.m, p.d, 9) }
  const daysToMonday = (8 - weekday(now)) % 7 || 7
  return [
    { label: 'In 3 hours', iso: new Date(now.getTime() + 3 * 3_600_000).toISOString() },
    { label: 'Tomorrow morning', iso: nineAm(addDays(startOfDay(now), 1)).toISOString() },
    { label: 'Next week', iso: nineAm(addDays(startOfDay(now), daysToMonday)).toISOString() },
  ]
}

/** "today 3:00–4:00 PM MDT", "Thu, Oct 8 3:00–4:00 PM MDT" */
export const fmtRange = (start: string | null | undefined, end: string | null | undefined) => {
  if (!start) return ''
  const s = new Date(start)
  const e = end ? new Date(end) : null
  const day = fmtWhen(start, { zone: false }).replace(/\s\d{1,2}:\d{2}\s?[AP]M$/i, '')
  return `${day} ${clock(s)}${e ? `–${clock(e)}` : ''} ${zoneAbbr(s)}`
}

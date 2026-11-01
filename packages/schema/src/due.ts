/**
 * "Due by …" typed into a task's title: the date comes out of the title and onto the task.
 *
 *   "Send Sue the deck due by Friday 3pm"   → "Send Sue the deck", Friday 3:00 PM
 *   "Renew passport (due Nov 12)"           → "Renew passport", Nov 12, 5:00 PM
 *   "Due by EOD: file the expense report"   → "File the expense report", today 5:00 PM
 *
 * Triggers are "due", "due by/on/before", "due date" and "deadline", so an ordinary "by" ("Call
 * Bob by phone") is left alone. A date without a time is due at close of business, 5 PM, in the
 * user's time zone, like the due-date presets. Text that doesn't parse as a date stays in the title.
 */

/** Close of business, the time a date-only due date lands on */
export const DUE_COB_HOUR = 17

type Ymd = { y: number; m: number; d: number }
type Hm = { h: number; mi: number }

const TRIGGER = /(^|[\s([{,;:–—-])((?:due(?:\s+(?:by|on|before|date))?|deadline)\s*:?\s*)/gi
const WD = '(sun(?:day)?|mon(?:day)?|tue(?:s(?:day)?)?|wed(?:s|nesday)?|thu(?:r(?:s(?:day)?)?)?|fri(?:day)?|sat(?:urday)?)'
const MON = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?'
const ORD = '(?:st|nd|rd|th)?'
const END = '(?![\\w/-]|:\\d)'
const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const COUNT: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, ten: 10 }

const re = (s: string) => new RegExp(`^${s}${END}`, 'i')
const R = {
  today: re('(today|tonight|tonite)'),
  tomorrow: re('(?:tomorrow|tmrw|tmw)'),
  endOf: re('(?:(?:the\\s+)?end\\s+of\\s+(?:the\\s+|this\\s+)?(week|month)|(eow|eom))'),
  nextWeek: re('next\\s+week'),
  weekday: re(`(?:(this|next|coming)\\s+)?${WD}`),
  monthDay: re(`${MON}\\s+(\\d{1,2})${ORD}(?:,?\\s+(\\d{4}))?`),
  dayMonth: re(`(?:the\\s+)?(\\d{1,2})${ORD}\\s+(?:of\\s+)?${MON}(?:,?\\s+(\\d{4}))?`),
  iso: re('(\\d{4})-(\\d{1,2})-(\\d{1,2})'),
  slash: re('(\\d{1,2})/(\\d{1,2})(?:/(\\d{4}|\\d{2}))?'),
  inN: re('in\\s+(\\d{1,3}|an?|one|two|three|four|five|six|seven|ten)\\s+(day|week)s?'),
  ampm: re('(?:at\\s+|@\\s*)?(\\d{1,2})(?::(\\d{2}))?\\s*([ap])\\.?m?\\.?'),
  clock: re('(?:at\\s+|@\\s*)?(\\d{1,2}):(\\d{2})'),
  bareAt: re('(?:at\\s+|@\\s*)(\\d{1,2})'),
  named: re('(?:at\\s+)?(noon|midday|midnight)'),
  cob: re('(eod|cob|end\\s+of\\s+(?:the\\s+)?(?:business\\s+|work\\s+)?day|close\\s+of\\s+(?:business|play))'),
}

// ---- time zone arithmetic (Intl only, so it runs on the server and in the browser) ----

const fmts = new Map<string, Intl.DateTimeFormat>()
function wall(at: Date, tz: string): Ymd & Hm {
  let f = fmts.get(tz)
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    fmts.set(tz, f)
  }
  const o: Record<string, number> = {}
  for (const p of f.formatToParts(at)) if (p.type !== 'literal') o[p.type] = Number(p.value)
  return { y: o.year!, m: o.month!, d: o.day!, h: o.hour === 24 ? 0 : o.hour!, mi: o.minute! }
}

/** The instant at wall-clock y-m-d h:mi in a zone (overflowing days and months roll over) */
function zoned({ y, m, d }: Ymd, { h, mi }: Hm, tz: string): Date {
  const w = Date.UTC(y, m - 1, d, h, mi)
  const offsetAt = (t: number) => { const p = wall(new Date(t), tz); return Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi) - Math.floor(t / 60_000) * 60_000 }
  let t = w - offsetAt(w)
  t = w - offsetAt(t) // a second pass settles DST edges
  return new Date(t)
}

const plus = (day: Ymd, n: number): Ymd => { const t = new Date(Date.UTC(day.y, day.m - 1, day.d + n)); return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() } }
const weekdayOf = (day: Ymd) => new Date(Date.UTC(day.y, day.m - 1, day.d)).getUTCDay()
const serial = (day: Ymd) => Date.UTC(day.y, day.m - 1, day.d) / 86_400_000
const valid = (day: Ymd) => { const t = new Date(Date.UTC(day.y, day.m - 1, day.d)); return day.m >= 1 && day.m <= 12 && t.getUTCDate() === day.d }

/** A date typed without a year: this year, unless that is well past (then next year's) */
function inferYear(today: Ymd, m: number, d: number, y?: string): Ymd {
  if (y) return { y: y.length === 2 ? 2000 + Number(y) : Number(y), m, d }
  const day = { y: today.y, m, d }
  return serial(day) < serial(today) - 60 ? { ...day, y: today.y + 1 } : day
}

// ---- the phrase after the trigger ----

type Parsed = { day: Ymd | null; time: Hm | null; dayDefault?: Hm; length: number }

function readDay(s: string, today: Ymd): { day: Ymd; len: number; time?: Hm } | null {
  let m: RegExpMatchArray | null
  if ((m = s.match(R.today))) return { day: today, len: m[0].length, ...(/^ton/i.test(m[1]!) ? { time: { h: 21, mi: 0 } } : {}) }
  if ((m = s.match(R.tomorrow))) return { day: plus(today, 1), len: m[0].length }
  if ((m = s.match(R.endOf))) {
    const unit = (m[1] ?? m[2]!).toLowerCase()
    if (unit === 'week' || unit === 'eow') return { day: plus(today, (5 - weekdayOf(today) + 7) % 7), len: m[0].length }
    return { day: plus({ y: today.y, m: today.m + 1, d: 1 }, -1), len: m[0].length }
  }
  if ((m = s.match(R.nextWeek))) return { day: plus(today, ((1 - weekdayOf(today) + 7) % 7) || 7), len: m[0].length }
  if ((m = s.match(R.monthDay))) {
    const day = inferYear(today, MONTHS.indexOf(m[1]!.slice(0, 3).toLowerCase()) + 1, Number(m[2]), m[3])
    return valid(day) ? { day, len: m[0].length } : null
  }
  if ((m = s.match(R.dayMonth))) {
    const day = inferYear(today, MONTHS.indexOf(m[2]!.slice(0, 3).toLowerCase()) + 1, Number(m[1]), m[3])
    return valid(day) ? { day, len: m[0].length } : null
  }
  if ((m = s.match(R.iso))) {
    const day = { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) }
    return valid(day) ? { day, len: m[0].length } : null
  }
  if ((m = s.match(R.slash))) {
    const day = inferYear(today, Number(m[1]), Number(m[2]), m[3])
    return valid(day) ? { day, len: m[0].length } : null
  }
  if ((m = s.match(R.inN))) {
    const n = COUNT[m[1]!.toLowerCase()] ?? Number(m[1])
    return { day: plus(today, m[2]!.toLowerCase() === 'week' ? 7 * n : n), len: m[0].length }
  }
  if ((m = s.match(R.weekday))) {
    const target = WEEKDAYS.indexOf(m[2]!.slice(0, 3).toLowerCase())
    const now = weekdayOf(today)
    let ahead = (target - now + 7) % 7
    // "next Friday" is next week's Friday, never this week's
    if (m[1]?.toLowerCase() === 'next') { if (ahead === 0) ahead = 7; if (now + ahead <= 6) ahead += 7 }
    // "Fri, Nov 6": the date after the weekday is the one meant
    const rest = s.slice(m[0].length)
    const sep = rest.match(/^,?\s+/)
    const exact = sep ? readDay(rest.slice(sep[0].length), today) : null
    if (exact && !R.weekday.test(rest.slice(sep![0].length))) return { ...exact, len: m[0].length + sep![0].length + exact.len }
    return { day: plus(today, ahead), len: m[0].length }
  }
  return null
}

function readTime(s: string): { time: Hm; len: number } | null {
  let m: RegExpMatchArray | null
  if ((m = s.match(R.cob))) return { time: { h: DUE_COB_HOUR, mi: 0 }, len: m[0].length }
  if ((m = s.match(R.named))) return { time: /^mid(?!day)/i.test(m[1]!) ? { h: 23, mi: 59 } : { h: 12, mi: 0 }, len: m[0].length }
  if ((m = s.match(R.ampm))) {
    const h = Number(m[1]), mi = Number(m[2] ?? 0)
    if (h < 1 || h > 12 || mi > 59) return null
    return { time: { h: (h % 12) + (m[3]!.toLowerCase() === 'p' ? 12 : 0), mi }, len: m[0].length }
  }
  if ((m = s.match(R.clock))) {
    const h = Number(m[1]), mi = Number(m[2])
    if (h > 23 || mi > 59) return null
    return { time: { h, mi }, len: m[0].length }
  }
  if ((m = s.match(R.bareAt))) {
    // "at 3" is an afternoon; "at 9" a morning
    const h = Number(m[1])
    if (h < 1 || h > 12) return null
    return { time: { h: h < 8 ? h + 12 : h === 12 ? 12 : h, mi: 0 }, len: m[0].length }
  }
  return null
}

/** Reads "[time] [day]" or "[day] [time]" from the start of s */
function readWhen(s: string, today: Ymd): Parsed | null {
  let at = 0, day: Ymd | null = null, time: Hm | null = null, dayDefault: Hm | undefined
  for (let i = 0; i < 2; i++) {
    const lead = s.slice(at).match(/^\s*,?\s*/)![0]
    const rest = s.slice(at + lead.length)
    const t: ReturnType<typeof readTime> = !time ? readTime(rest) : null
    if (t) { time = t.time; at += lead.length + t.len; continue }
    const on = rest.match(/^on\s+/i)?.[0] ?? ''
    const d: ReturnType<typeof readDay> = !day ? readDay(rest.slice(on.length), today) : null
    if (d) { day = d.day; if (d.time) dayDefault = d.time; at += lead.length + on.length + d.len; continue }
    break
  }
  if (!day && !time) return null
  return { day, time, ...(dayDefault ? { dayDefault } : {}), length: at }
}

const tidyEnd = (s: string) => s.replace(/[\s,;:–—([{-]+$/, '')
const tidyStart = (s: string) => s.replace(/^[\s,;:.–—)\]}-]+/, '')

/**
 * Takes a due date out of a task title. Returns null when the title has no due phrase, or when
 * taking it out would leave no title.
 */
export function extractDue(title: string, o: { now: Date; tz: string }): { title: string; dueAt: string } | null {
  let tz = o.tz
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }) } catch { tz = 'UTC' }
  const nowWall = wall(o.now, tz)
  const today: Ymd = { y: nowWall.y, m: nowWall.m, d: nowWall.d }
  for (const m of title.matchAll(TRIGGER)) {
    const start = m.index! + m[1]!.length
    const after = start + m[2]!.length
    const when = readWhen(title.slice(after), today)
    if (!when) continue
    let day = when.day ?? today
    const time = when.time ?? when.dayDefault ?? { h: DUE_COB_HOUR, mi: 0 }
    // A time alone that has already passed today means tomorrow
    if (!when.day && zoned(day, time, tz).getTime() <= o.now.getTime()) day = plus(day, 1)
    const before = tidyEnd(title.slice(0, start))
    const rest = tidyStart(title.slice(after + when.length))
    const joined = before && rest ? `${before}${/^[A-Za-z0-9]/.test(rest) ? ' ' : ''}${rest}` : before || rest
    const clean = joined.trim()
    if (!clean) return null
    return { title: before ? clean : clean.charAt(0).toUpperCase() + clean.slice(1), dueAt: zoned(day, time, tz).toISOString() }
  }
  return null
}

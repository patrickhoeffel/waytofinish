/**
 * The time zone the whole interface shows times in. "auto" follows the device, so the schedule
 * reads in the zone you are actually in as you travel; a fixed IANA zone pins it.
 * All formatting and day arithmetic goes through here so days, the strip and labels agree.
 */
const KEY = 'weftotum.zone'
export const deviceZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone

let preference: string = (() => { try { return localStorage.getItem(KEY) || 'auto' } catch { return 'auto' } })()
export const zonePreference = () => preference
export const zone = () => (preference === 'auto' ? deviceZone() : preference)
export function setZonePreference(p: string) {
  preference = p
  try { localStorage.setItem(KEY, p) } catch { /* convenience only */ }
}

/** Format a Date in the display zone. */
export const fmt = (d: Date, opts: Intl.DateTimeFormatOptions) => d.toLocaleString([], { ...opts, timeZone: zone() })

/** "MDT", "GMT+2"… for the display zone at that instant (abbreviations change with DST). */
export const zoneAbbr = (d = new Date(), z = zone()) =>
  new Intl.DateTimeFormat([], { timeZone: z, timeZoneName: 'short' }).formatToParts(d).find((p) => p.type === 'timeZoneName')?.value ?? z

type Parts = { y: number; m: number; d: number; h: number; mi: number }
const partsFmt = new Map<string, Intl.DateTimeFormat>()
export function parts(date: Date, z = zone()): Parts {
  let f = partsFmt.get(z)
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: z, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    partsFmt.set(z, f)
  }
  const o: Record<string, number> = {}
  for (const p of f.formatToParts(date)) if (p.type !== 'literal') o[p.type] = Number(p.value)
  return { y: o.year!, m: o.month!, d: o.day!, h: o.hour === 24 ? 0 : o.hour!, mi: o.minute! }
}

/** The instant at wall-clock y-m-d h:mi in the display zone (overflowing days/months roll over). */
export function zonedTime(y: number, m: number, d: number, h = 0, mi = 0, z = zone()): Date {
  const wall = Date.UTC(y, m - 1, d, h, mi)
  const offsetAt = (t: number) => {
    const p = parts(new Date(t), z)
    return Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi) - Math.floor(t / 60_000) * 60_000
  }
  let t = wall - offsetAt(wall)
  t = wall - offsetAt(t) // second pass settles DST edges
  return new Date(t)
}

export const startOfDay = (d: Date) => { const p = parts(d); return zonedTime(p.y, p.m, p.d) }
export const addDays = (d: Date, n: number) => { const p = parts(d); return zonedTime(p.y, p.m, p.d + n, p.h, p.mi) }
/** 0 = Sunday … 6 = Saturday, in the display zone */
export const weekday = (d: Date) => { const p = parts(d); return new Date(Date.UTC(p.y, p.m - 1, p.d)).getUTCDay() }
export const hourOf = (d: Date) => parts(d).h
export const dayKey = (d: Date) => { const p = parts(d); return `${p.y}-${p.m}-${p.d}` }
export const sameDay = (a: Date, b: Date) => dayKey(a) === dayKey(b)
/** All-day events carry a calendar date: midnight of that date in the display zone. */
export const atDate = (isoDate: string) => { const [y, m, d] = isoDate.split('-').map(Number); return zonedTime(y!, m!, d!) }

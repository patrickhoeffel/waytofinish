import { addDays, fmt, parts, startOfDay, weekday } from './zone'

export { addDays, startOfDay }

/** The calendar period chosen in the strip; the task list shows only what falls inside it. */
export type Zoom = 'day' | 'week' | 'workweek'

/** Sunday-start week, as US calendars are, in the display zone. */
export const startOfWeek = (d: Date) => addDays(startOfDay(d), -weekday(d))

/**
 * The window a zoom shows around the anchor day: the day; its Sunday-to-Saturday week; or that
 * week's Monday to Friday. `step` is how far Previous / Next move (a work week moves by a week).
 */
export function periodOf(zoom: Zoom, anchor: Date) {
  if (zoom === 'day') return { from: startOfDay(anchor), to: addDays(startOfDay(anchor), 1), days: 1, step: 1 }
  const from = zoom === 'week' ? startOfWeek(anchor) : addDays(startOfWeek(anchor), 1)
  const days = zoom === 'week' ? 7 : 5
  return { from, to: addDays(from, days), days, step: 7 }
}

/** "Today · Tue, Oct 7", "Tomorrow · Wed, Oct 8", "Thu, Oct 9" */
export function dayLabel(d: Date, now = new Date()) {
  const base = fmt(d, { weekday: 'short', month: 'short', day: 'numeric', ...(parts(d).y !== parts(now).y ? { year: 'numeric' } : {}) })
  const diff = Math.round((startOfDay(d).getTime() - startOfDay(now).getTime()) / 86_400_000)
  if (diff === 0) return `Today · ${base}`
  if (diff === 1) return `Tomorrow · ${base}`
  if (diff === -1) return `Yesterday · ${base}`
  return base
}

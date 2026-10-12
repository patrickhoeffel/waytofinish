import { addDays, fmt, parts, startOfDay, weekday } from './zone'

export { addDays, startOfDay }

/** The calendar period chosen in the strip; the task list shows only what falls inside it. */
export type Zoom = 'day' | 'week'

/** Monday-start week, the common work calendar convention, in the display zone. */
export const startOfWeek = (d: Date) => addDays(startOfDay(d), -((weekday(d) + 6) % 7))

export function periodOf(zoom: Zoom, anchor: Date) {
  const from = zoom === 'day' ? startOfDay(anchor) : startOfWeek(anchor)
  const days = zoom === 'day' ? 1 : 7
  return { from, to: addDays(from, days), days }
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

/** The calendar period chosen in the strip; the task list shows only what falls inside it. */
export type Zoom = 'day' | 'week'

export const startOfDay = (d: Date) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x }
export const addDays = (d: Date, n: number) => { const x = new Date(d); x.setDate(x.getDate() + n); return x }
/** Monday-start week, the common work calendar convention. */
export const startOfWeek = (d: Date) => { const x = startOfDay(d); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return x }

export function periodOf(zoom: Zoom, anchor: Date) {
  const from = zoom === 'day' ? startOfDay(anchor) : startOfWeek(anchor)
  const days = zoom === 'day' ? 1 : 7
  return { from, to: addDays(from, days), days }
}

/** "Today · Tue, Oct 7", "Tomorrow · Wed, Oct 8", "Thu, Oct 9" */
export function dayLabel(d: Date, now = new Date()) {
  const base = d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric', ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}) })
  const diff = Math.round((startOfDay(d).getTime() - startOfDay(now).getTime()) / 86_400_000)
  if (diff === 0) return `Today · ${base}`
  if (diff === 1) return `Tomorrow · ${base}`
  if (diff === -1) return `Yesterday · ${base}`
  return base
}

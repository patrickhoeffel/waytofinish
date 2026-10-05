export const fmtWhen = (iso: string | null | undefined) => {
  if (!iso) return ''
  const d = new Date(iso)
  const now = new Date()
  const sameDay = d.toDateString() === now.toDateString()
  const tomorrow = new Date(now); tomorrow.setDate(now.getDate() + 1)
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  if (sameDay) return `today ${time}`
  if (d.toDateString() === tomorrow.toDateString()) return `tomorrow ${time}`
  const opts: Intl.DateTimeFormatOptions = { weekday: 'short', month: 'short', day: 'numeric' }
  if (d.getFullYear() !== now.getFullYear()) opts.year = 'numeric'
  return `${d.toLocaleDateString([], opts)} ${time}`
}

export const isOverdue = (iso: string | null | undefined) => !!iso && new Date(iso).getTime() < Date.now()

/** <input type="datetime-local"> works in local time without a zone. */
export const toLocalInput = (iso: string | null | undefined) => {
  if (!iso) return ''
  const d = new Date(iso)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}
export const fromLocalInput = (v: string) => (v ? new Date(v).toISOString() : null)

/** "Move to later" choices. */
export function laterOptions(now = new Date()) {
  const at = (d: Date, h: number) => { const x = new Date(d); x.setHours(h, 0, 0, 0); return x }
  const tomorrow = new Date(now); tomorrow.setDate(now.getDate() + 1)
  const monday = new Date(now); monday.setDate(now.getDate() + ((8 - now.getDay()) % 7 || 7))
  const inThree = new Date(now.getTime() + 3 * 3_600_000)
  return [
    { label: 'In 3 hours', iso: inThree.toISOString() },
    { label: 'Tomorrow morning', iso: at(tomorrow, 9).toISOString() },
    { label: 'Next week', iso: at(monday, 9).toISOString() },
  ]
}

/** "Thu Oct 8 · 3:00–4:00 PM", or "today 3:00–4:00 PM" */
export const fmtRange = (start: string | null | undefined, end: string | null | undefined) => {
  if (!start) return ''
  const s = new Date(start)
  const e = end ? new Date(end) : null
  const day = fmtWhen(start).replace(/\s\d{1,2}:\d{2}\s?[AP]M$/i, '')
  const t = (d: Date) => d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  return `${day} ${t(s)}${e ? `–${t(e)}` : ''}`
}

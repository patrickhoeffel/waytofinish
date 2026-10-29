import type { TodoGroup, TodoItem, TodoVerb } from '@weftotum/schema'
import type { FocusDraft } from './focus'
import { scoreMessage, span, type MessageFacts } from './focus-lanes'

/**
 * The to-do list's rules. Every signal becomes zero or one task, phrased by what it asks of you:
 * Read, Reply (reading implied), Do, Prepare, Attend (with light prep folded in), Nudge. Newsletters,
 * notices and FYI mail are not tasks. Pure: built from the scored Focus drafts, no database access.
 */
export type { TodoGroup, TodoItem, TodoVerb }
export const TODO_GROUPS: TodoGroup[] = ['now', 'today', 'tomorrow', 'week', 'upcoming', 'later', 'waiting']

/**
 * The week group after tomorrow. Sunday to Wednesday it's the rest of this week, through Saturday
 * ("This Week"); Thursday to Saturday so little of the week is left that it runs through the end of
 * next week ("Next Week"). Weeks run Sunday to Saturday. Dates are local YYYY-MM-DD.
 */
export function weekWindow(today: string): { label: 'This Week' | 'Next Week'; end: string } {
  const wd = new Date(`${today}T12:00:00Z`).getUTCDay() // 0 = Sunday
  const thisWeek = wd <= 3
  return { label: thisWeek ? 'This Week' : 'Next Week', end: addDays(today, 6 - wd + (thisWeek ? 0 : 7)) }
}

export type TodoSource = Pick<FocusDraft, 'id' | 'type' | 'title' | 'at' | 'due' | 'lane' | 'importance' | 'urgency' | 'reasons' | 'refs' | 'queues'> & Pick<FocusDraft, 'facts' | 'extra'>

const HOUR = 3_600_000
/** Prep that is only reading or reviewing: it folds into "Prep for and attend" */
export const LIGHT_PREP = /^(read|re-?read|review|skim|look (over|through|at)|go (over|through)|check|glance)\b|read the materials/i
/** Commitments that are themselves the reply, so a separate Reply would be a duplicate */
const REPLY_TASK = /^(reply|respond|answer|get back|write back|follow up with|email|message|text|send (a )?(reply|response|note|answer))\b/i

export const firstName = (name: string | null | undefined): string => {
  const n = (name ?? '').trim()
  if (!n) return 'them'
  if (n.includes('@')) return n.split('@')[0]!.split(/[._]/)[0]!.replace(/^\w/, (c) => c.toUpperCase())
  return n.split(/\s+/)[0]!
}
const clip = (s: string, n = 70) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s)

/** YYYY-MM-DD of an instant in a time zone */
export function dayIn(tz: string, at: Date | string): string {
  const d = typeof at === 'string' ? new Date(at) : at
  try { return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d) } catch { return d.toISOString().slice(0, 10) }
}
const addDays = (ymd: string, n: number) => { const d = new Date(`${ymd}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10) }

/** A thread counts as handled when it was marked read, replied or "no reply needed" after its newest message */
export const isHandled = (e: { handledAt?: string | null; observedAt?: string } | undefined) =>
  !!e?.handledAt && !!e.observedAt && e.handledAt >= e.observedAt

export function buildTodo(drafts: TodoSource[], o: { now: Date; tz: string }): TodoItem[] {
  const t = o.now.getTime()
  const today = dayIn(o.tz, o.now)
  const tomorrow = addDays(today, 1)
  const weekEnd = weekWindow(today).end
  const items: TodoItem[] = []
  const meetingKey = (d: TodoSource) => d.extra?.task?.meetingId ?? d.refs.meetingId ?? d.extra?.task?.id ?? d.id
  const attendWindow = (d: TodoSource) => {
    const task = d.extra?.task
    if (!task?.startsAt || !task.endsAt) return false
    if (new Date(task.endsAt).getTime() <= t) return false
    return dayIn(o.tz, task.startsAt) <= tomorrow
  }
  const attending = new Map(drafts.filter((d) => d.type === 'meeting' && attendWindow(d)).map((d) => [meetingKey(d), d]))
  const folded = new Map<string, string[]>() // meeting -> light prep task ids
  // When each meeting ends: prep for a meeting that is over is a missed loop, not a to-do
  const meetingEnds = new Map<string, number>()
  for (const d of drafts) if (d.type === 'meeting' && d.extra?.task?.endsAt) meetingEnds.set(meetingKey(d), new Date(d.extra.task.endsAt).getTime())

  for (const d of drafts) {
    const e = d.extra ?? {}
    const base = { sourceId: d.queues.system, groupKey: e.groupKey ?? null, importance: d.importance, urgency: d.urgency }

    if (d.type === 'message') {
      const f = d.facts as MessageFacts | undefined
      if (!f || f.kind !== 'message' || isHandled(e)) continue
      // The thread's own needs, ignoring that it has tasks (a commitment covers reading, not replying)
      const s = scoreMessage({ ...f, hasOpenTasks: false }, t)
      const needsReply = s.lane === 'reply' || s.lane === 'now'
      if (f.hasOpenTasks) {
        if (!needsReply || (e.openTaskTitles ?? []).some((x) => REPLY_TASK.test(x))) continue
      } else if (!needsReply && s.lane !== 'read') continue
      const who = firstName(e.senderName)
      const subject = e.chat ? clip(e.snippet ?? '', 60) : clip(e.subject ?? d.title)
      const at = e.observedAt ?? d.at
      const ref = { messageId: d.refs.messageId! }
      if (needsReply) {
        const waiting = s.reasons.find((r) => r.startsWith('Waiting '))
        const why = [waiting ? `${who} is waiting ${waiting.slice(8)}` : `${who} asked you`, ...s.reasons.filter((r) => r === 'Important sender' || r === 'Important')].slice(0, 2)
        items.push({ ...base, importance: s.importance, urgency: s.urgency, id: `thread:${ref.messageId}`, verb: 'reply', combined: 'read+reply',
          title: subject ? `Reply to ${who}: ${subject}` : `Reply to ${who}`, group: s.lane === 'now' ? 'now' : 'today', why, at, due: null,
          size: e.chat ? 'quick' : 'short', refs: ref })
      } else {
        const why = s.reasons.filter((r) => r !== 'Worth reading')
        items.push({ ...base, importance: s.importance, urgency: s.urgency, id: `thread:${ref.messageId}`, verb: 'read',
          title: e.chat ? `Read ${who}'s message${subject ? `: ${subject}` : ''}` : `Read: ${subject}`,
          group: dayIn(o.tz, at) === today ? 'today' : 'later', why: (why.length ? why : ['Worth reading']).slice(0, 2),
          at, due: null, size: e.chat ? 'quick' : 'short', refs: ref })
      }
      continue
    }

    if (d.type === 'meeting') continue // built below, once its light prep is known

    // Tasks
    const task = e.task
    if (!task) continue
    const due = task.dueAt
    const overdue = !!due && new Date(due).getTime() < t
    if (e.direction === 'owed_to_me') {
      const name = e.counterpart ?? null
      const lead = name ? name.split(/\s+/)[0]! : ''
      const thing = lead ? task.title.replace(new RegExp(`^${lead.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s+(to\\s+)?`, 'i'), '') : task.title
      items.push({ ...base, id: `task:${task.id}`, verb: 'nudge', due, at: due ?? d.at, size: 'quick', refs: { taskId: task.id },
        title: overdue ? `Nudge ${firstName(name)}: ${clip(thing)}` : name ? `Waiting on ${firstName(name)}: ${clip(thing)}` : `Waiting: ${clip(task.title)}`,
        group: overdue ? 'today' : 'waiting', why: overdue ? [`Overdue ${span(t - new Date(due!).getTime())}`] : due ? [`Due in ${span(new Date(due).getTime() - t)}`] : [] })
      continue
    }
    const suggested = task.status === 'proposed'
    if (task.kind === 'prep' && task.meetingId) {
      const ends = meetingEnds.get(task.meetingId)
      // The meeting is over (or gone from the calendar and the prep is a day past due): drop it
      if (ends !== undefined ? ends <= t : !!due && new Date(due).getTime() < t - 24 * HOUR) continue
      const light = LIGHT_PREP.test(task.title) || (task.checklist?.length ?? 0) > 0
      const userTyped = !suggested && !e.extractedBy && !(task.checklist?.length)
      if (light && !userTyped && attending.has(task.meetingId)) {
        folded.set(task.meetingId, [...(folded.get(task.meetingId) ?? []), task.id])
        continue
      }
    }
    const verb: TodoVerb = task.kind === 'prep' ? 'prepare' : 'do'
    const dueDay = due ? dayIn(o.tz, due) : null
    // No date: Later, always at the bottom. Dated: by day, then the week window, then Upcoming.
    const group: TodoGroup = d.lane === 'now' && !suggested ? 'now'
      : overdue || dueDay === today ? 'today'
      : !dueDay ? 'later'
      : dueDay === tomorrow ? 'tomorrow'
      : dueDay <= weekEnd ? 'week' : 'upcoming'
    const why = d.reasons.filter((r) => r !== 'To do' && r !== 'Prep' && r !== 'Suggested' && r !== 'Follow-up' && r !== 'You owe this')
    if (task.meetingTitle && task.kind !== 'task') why.push(task.kind === 'prep' ? `For ${clip(task.meetingTitle, 30)}` : `After ${clip(task.meetingTitle, 30)}`)
    if (suggested) why.unshift('Suggested')
    items.push({ ...base, id: `task:${task.id}`, verb, title: task.title, group, why: why.slice(0, 2), at: due ?? d.at, due,
      size: null, refs: { taskId: task.id, ...(task.meetingId ? { meetingId: task.meetingId } : {}) }, ...(suggested ? { suggested: true } : {}) })
  }

  for (const [meetingId, d] of attending) {
    const task = d.extra!.task!
    const start = new Date(task.startsAt!).getTime(), end = new Date(task.endsAt!).getTime()
    const preps = folded.get(meetingId) ?? []
    const until = start - t
    const isToday = dayIn(o.tz, task.startsAt!) === today
    const why = [start <= t ? 'In progress' : until <= 2 * HOUR ? `Starts in ${span(until)}` : isToday ? 'Today' : 'Tomorrow']
    if (preps.length) why.push(preps.length === 1 ? 'Light prep' : `${preps.length} light prep items`)
    items.push({
      id: `meeting:${meetingId}`, verb: 'attend', ...(preps.length ? { combined: 'prep+attend' as const } : {}),
      title: preps.length ? `Prep for and attend ${task.title}` : `Attend ${task.title}`,
      group: start <= t || until <= 2 * HOUR ? 'now' : isToday ? 'today' : 'tomorrow',
      why, sourceId: d.queues.system, groupKey: d.extra?.groupKey ?? null, at: task.startsAt!, due: task.startsAt!,
      importance: d.importance, urgency: start <= t ? 1 : d.urgency, size: end - start >= HOUR ? 'long' : 'short',
      refs: { taskId: task.id, meetingId, ...(preps.length ? { prepTaskIds: preps } : {}) }, joinUrl: d.extra?.joinUrl ?? null,
    })
  }
  return items.sort(todoOrder)
}

/** Within a group: accepted before suggested, then the most urgent, then the most important, then the soonest */
export function todoOrder(a: TodoItem, b: TodoItem): number {
  return Number(!!a.suggested) - Number(!!b.suggested) || b.urgency - a.urgency || b.importance - a.importance || a.at.localeCompare(b.at)
}

export function groupTodo(items: TodoItem[]): { key: TodoGroup; items: TodoItem[] }[] {
  return TODO_GROUPS.map((key) => ({ key, items: items.filter((i) => i.group === key).sort(todoOrder) }))
}

import type { TodoGroup } from '@weftotum/schema'
import { addDays, parts, weekday, zonedTime } from '../zone'

/** Groups a task can be dragged onto. Now and Waiting are earned, not chosen. */
export const DROP_GROUPS: TodoGroup[] = ['today', 'tomorrow', 'week', 'upcoming', 'later']

const COB = 17

/** Wall-clock day n days from `from`, at h:mi, in the display zone */
const dayAt = (from: Date, n: number, h: number, mi = 0) => { const p = parts(from); return zonedTime(p.y, p.m, p.d + n, h, mi) }
/** The task's own time of day, or close of business when it has none */
const timeOf = (due: string | null) => { if (!due) return { h: COB, mi: 0 }; const p = parts(new Date(due)); return { h: p.h, mi: p.mi } }

/**
 * The due date a task gets when it's dropped on a group (null = no date). Times of day are kept
 * where they make sense; otherwise close of business (5 PM). The week group lands on Friday of its
 * window; Upcoming on the Monday after it; Later clears the date.
 */
export function dueForGroup(group: TodoGroup, due: string | null, now = new Date()): string | null {
  const t = timeOf(due)
  switch (group) {
    case 'today': {
      const at = dayAt(now, 0, t.h, t.mi)
      if (at > now) return at.toISOString()
      const cob = dayAt(now, 0, COB)
      if (cob > now) return cob.toISOString()
      // After close of business: the next full hour, still today
      const p = parts(now)
      return zonedTime(p.y, p.m, p.d, Math.min(p.h + 1, 23), p.h + 1 > 23 ? 30 : 0).toISOString()
    }
    case 'tomorrow': return dayAt(now, 1, t.h, t.mi).toISOString()
    case 'week': {
      // Sunday–Wednesday the window ends this Saturday, Thursday–Saturday next Saturday; Friday of it
      const wd = weekday(now)
      const toSaturday = 6 - wd + (wd <= 3 ? 0 : 7)
      return dayAt(now, toSaturday - 1, COB).toISOString()
    }
    case 'upcoming': {
      const wd = weekday(now)
      const toSaturday = 6 - wd + (wd <= 3 ? 0 : 7)
      return dayAt(now, toSaturday + 2, 9).toISOString() // the Monday after the week window, 9 AM
    }
    case 'later': return null
    default: return due
  }
}

/** Push a task out by n days, keeping its time (from today at close of business when it has no date) */
export function pushDays(due: string | null, n: number, now = new Date()): string {
  if (!due) return dayAt(now, n, COB).toISOString()
  const base = new Date(due) < now ? now : new Date(due)
  const t = timeOf(due)
  return dayAt(base, n, t.h, t.mi).toISOString()
}


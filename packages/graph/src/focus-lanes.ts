/**
 * Filter and Focus: which action lane an item belongs to, and how important and urgent it is.
 * Deterministic and free: no model calls. Every item lands in exactly one lane, Now · Reply · Do ·
 * Read · Glance, or in Skip (kept in its source, just not in the lanes).
 *
 * Importance (0..1) asks who and what: sender tier and the message's own triage, projects, direct
 * messages, your own commitments, priority. Urgency (0..1) asks when: due or overdue, a meeting
 * starting soon, how long someone has been waiting, how recent it is.
 */
export type FocusLane = 'now' | 'reply' | 'do' | 'read' | 'glance' | 'skip'
export const FOCUS_LANES: Exclude<FocusLane, 'skip'>[] = ['now', 'reply', 'do', 'read', 'glance']

export type Tier = 'important' | 'sometimes' | 'ignore' | null

/** One thread, as far as Focus needs to know it */
export type MessageFacts = {
  kind: 'message'
  /** The message's own triage, else null */
  importance: Tier
  /** The sender's tier, else null */
  senderTier: Tier
  /** Automated mail: mailing-list headers, a no-reply address, Gmail's Promotions, Social, Updates or
   *  Forums categories, or a Newsletters, Promotions or Notifications tag. Never asks for a reply. */
  bulk: boolean
  /** The newest message came from you */
  fromMe: boolean
  /** A direct (one-to-one) chat. Email never counts: it needs an actual question or request */
  direct: boolean
  /** An automated calendar notice (accepted, declined, updated invitation) */
  notice?: boolean
  /** Gmail still marks it unread; null when not known */
  unread: boolean | null
  /** The text reads like a question or a request */
  asks: boolean
  /** It already has open tasks (they stand in for it) */
  hasOpenTasks: boolean
  inProject: boolean
  /** ISO time of the newest message */
  at: string
}

export type TaskFacts = {
  kind: 'task'
  status: 'proposed' | 'open' | 'in_progress' | 'waiting'
  /** -2..2 */
  priority: number
  /** task, prep or followup */
  role: 'task' | 'prep' | 'followup'
  due: string | null
  inProject: boolean
  /** Something you owe someone (versus owed to you) */
  iOwe: boolean
}

export type MeetingFacts = {
  kind: 'meeting'
  start: string
  end: string
  attendees: number
}

export type FocusFacts = MessageFacts | TaskFacts | MeetingFacts
export type Scored = { lane: FocusLane; importance: number; urgency: number; reasons: string[] }

const HOUR = 3_600_000
const clamp = (n: number) => Math.max(0, Math.min(1, Math.round(n * 100) / 100))
const ago = (iso: string, now: number) => now - new Date(iso).getTime()

/** "3h", "2 days", "45 min" */
export function span(ms: number): string {
  const m = Math.round(Math.abs(ms) / 60_000)
  if (m < 60) return `${Math.max(1, m)} min`
  const h = Math.round(m / 60)
  if (h < 48) return `${h}h`
  return `${Math.round(h / 24)} days`
}

const TIER_IMPORTANCE: Record<Exclude<Tier, null>, number> = { important: 0.85, sometimes: 0.55, ignore: 0.1 }

export function scoreMessage(f: MessageFacts, now: number): Scored {
  const reasons: string[] = []
  const tier = f.importance ?? f.senderTier
  if (tier === 'ignore' || (f.senderTier === 'ignore' && f.importance !== 'important' && f.importance !== 'sometimes')) {
    return { lane: 'skip', importance: 0.1, urgency: 0, reasons: [f.importance === 'ignore' ? 'Triaged as ignore' : 'Ignored sender'] }
  }
  if (f.notice) return { lane: 'skip', importance: 0.2, urgency: 0, reasons: ['Calendar notice'] }
  let importance = tier ? TIER_IMPORTANCE[tier] : 0.4
  if (tier === 'important') reasons.push(f.importance === 'important' ? 'Important' : 'Important sender')
  if (f.direct && !f.bulk) { importance += 0.1; reasons.push('Direct to you') }
  if (f.inProject) importance += 0.1
  if (f.bulk) { importance -= 0.3; reasons.push('Automated') }
  importance = clamp(importance)

  const age = ago(f.at, now)
  if (age > 14 * 24 * HOUR) return { lane: 'skip', importance, urgency: 0, reasons: ['Older than two weeks'] }
  if (f.hasOpenTasks) return { lane: 'skip', importance, urgency: 0, reasons: ['Covered by its tasks'] }

  const needsReply = !f.bulk && !f.fromMe && (f.asks || f.direct)
  let urgency: number
  if (needsReply) {
    urgency = age > 48 * HOUR ? 0.85 : age > 24 * HOUR ? 0.75 : age > 4 * HOUR ? 0.5 : 0.35
    reasons.push(`Waiting ${span(age)}`)
  } else {
    urgency = age < 6 * HOUR ? 0.4 : age < 24 * HOUR ? 0.3 : 0.15
  }
  urgency = clamp(urgency)

  if (importance >= 0.7 && urgency >= 0.7 && needsReply) return { lane: 'now', importance, urgency, reasons }
  if (needsReply) return { lane: 'reply', importance, urgency, reasons: reasons.length ? reasons : ['Asks you something'] }
  if (f.fromMe) return { lane: 'skip', importance, urgency, reasons: ['You wrote last'] }
  if (age > 7 * 24 * HOUR) return { lane: 'skip', importance, urgency, reasons: ['Older than a week'] }
  if (f.unread === false && tier !== 'important') return { lane: 'skip', importance, urgency, reasons: ['Already read'] }
  if (!f.bulk && (tier === 'important' || tier === 'sometimes')) return { lane: 'read', importance, urgency, reasons: reasons.length ? reasons : ['Worth reading'] }
  return { lane: 'glance', importance, urgency, reasons: reasons.length ? reasons : ['FYI'] }
}

export function scoreTask(f: TaskFacts, now: number): Scored {
  const reasons: string[] = []
  let importance = f.priority >= 2 ? 0.9 : f.priority === 1 ? 0.75 : f.priority <= -1 ? 0.45 : 0.6
  if (f.priority >= 1) reasons.push(f.priority >= 2 ? 'Urgent priority' : 'High priority')
  if (f.iOwe) { importance += 0.1; reasons.push('You owe this') }
  if (f.inProject) importance += 0.05
  if (f.status === 'proposed') { importance -= 0.15; reasons.push('Suggested') }
  importance = clamp(importance)

  let urgency = 0.2
  if (f.due) {
    const until = new Date(f.due).getTime() - now
    if (until < 0) { urgency = 1; reasons.unshift(`Overdue ${span(until)}`) }
    else if (until < 3 * HOUR) { urgency = 0.95; reasons.unshift(`Due in ${span(until)}`) }
    else if (until < 24 * HOUR) { urgency = 0.8; reasons.unshift(`Due in ${span(until)}`) }
    else if (until < 72 * HOUR) { urgency = 0.55; reasons.unshift(`Due in ${span(until)}`) }
    else if (until < 7 * 24 * HOUR) { urgency = 0.35; reasons.unshift(`Due in ${span(until)}`) }
  }
  urgency = clamp(urgency)
  if (f.role === 'prep') reasons.push('Prep')
  if (f.role === 'followup') reasons.push('Follow-up')
  const lane: FocusLane = importance >= 0.7 && urgency >= 0.7 && f.status !== 'proposed' ? 'now' : 'do'
  return { lane, importance, urgency, reasons: reasons.length ? reasons : ['To do'] }
}

export function scoreMeeting(f: MeetingFacts, now: number): Scored {
  const start = new Date(f.start).getTime(), end = new Date(f.end).getTime()
  if (end <= now) return { lane: 'skip', importance: 0.5, urgency: 0, reasons: ['Ended'] }
  const importance = clamp(0.7 + (f.attendees > 0 && f.attendees <= 4 ? 0.1 : 0))
  if (start <= now) return { lane: 'now', importance, urgency: 1, reasons: ['In progress'] }
  const until = start - now
  if (until <= 2 * HOUR) return { lane: 'now', importance, urgency: 0.95, reasons: [`Meeting in ${span(until)}`] }
  if (until <= 24 * HOUR) return { lane: 'do', importance, urgency: clamp(0.6 - until / (24 * HOUR) * 0.2), reasons: [`Meeting in ${span(until)}`] }
  return { lane: 'skip', importance, urgency: 0.2, reasons: ['Later than tomorrow'] }
}

export function score(f: FocusFacts, now = Date.now()): Scored {
  return f.kind === 'message' ? scoreMessage(f, now) : f.kind === 'task' ? scoreTask(f, now) : scoreMeeting(f, now)
}

/**
 * Questions and requests in a snippet or subject: enough to suggest a reply is owed. A question mark,
 * or a request put to you. Not "please", "review" or "confirm" alone: every automated notice says those.
 */
export function looksLikeAsk(text: string): boolean {
  const t = text.toLowerCase()
  return /\?/.test(t) || /\b(can you|could you|would you|will you|let me know|thoughts on|your thoughts|can we|are you able|do you have|any chance|when are you|are you free|please (send|share|reply|respond|call|let)|let's (talk|meet|chat))\b/.test(t)
}

/** Subjects that mark transactional mail: receipts, payments, security and sign-in notices, codes */
export function looksTransactional(subject: string): boolean {
  return /\b(receipt|invoice|payment (was |has been )?(received|processed|scheduled|confirmed)|your (order|payment|transfer|statement|bill|package|delivery|subscription)|transaction|security (alert|notice)|account (activity|security)|new (sign-?in|login|device)|successful login|verification code|one-time (code|password)|password (reset|changed)|passkey|alert:)/i.test(subject)
}

/** Order within a lane: the most important and urgent first, then the newest */
export function laneOrder(a: { importance: number; urgency: number; at: string }, b: { importance: number; urgency: number; at: string }): number {
  const sa = a.importance * 0.55 + a.urgency * 0.45, sb = b.importance * 0.55 + b.urgency * 0.45
  return sb - sa || b.at.localeCompare(a.at)
}

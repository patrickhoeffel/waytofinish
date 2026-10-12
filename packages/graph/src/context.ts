/**
 * Event context: how strongly a message relates to a meeting. One scorer serves automatic linking
 * (high confidence, with Undo) and suggestions (medium). Works for meetings with no invite and no
 * attendee list, like an event you typed into your own calendar, by reading the message itself.
 */
const STOP = new Set(['the', 'a', 'an', 'and', 'or', 'for', 'of', 'to', 'on', 'in', 'at', 'with', 'from', 're', 'fw', 'fwd', 'your', 'you', 'our', 'is', 'are', 'mtg', 'meeting', 'call', 'sync', 'update', 'weekly', 'daily', 'new', 'this', 'that', 'will', 'can', 'have', 'has', 'was', 'were', 'be', 'all', 'any', 'zoom', 'google', 'gmail', 'com', 'org', 'net', 'www', 'http', 'https'])
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']

/** Meaningful words: no stop words, and no bare numbers (years and dates appear in everything). */
export const words = (t: string) => new Set(t.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter((w) => w.length > 2 && !STOP.has(w) && !/^\d+$/.test(w)))

/** "His Healing Light Ministries" → hhlm (also hhl), from runs of capitalised words. */
export function acronyms(text: string): Set<string> {
  const out = new Set<string>()
  for (const run of text.match(/(?:\b[A-Z][a-zA-Z]+(?:\s+|$)){3,6}/g) ?? []) {
    const letters = run.trim().split(/\s+/).map((w) => w[0]!.toLowerCase()).join('')
    for (let n = 3; n <= letters.length; n++) out.add(letters.slice(0, n))
  }
  return out
}

export type ScoreMessage = {
  subject: string
  snippet: string
  from: string | null
  observedAt: string
  tags: string[]
}
export type ScoreEvent = {
  title: string
  start: string
  end: string
  attendeeEmails: string[]
  organizer: string | null
  /** Weekday of the meeting (0 = Sunday) in the user's zone */
  weekday: number
}

export const BEFORE_DAYS = 10
export const AFTER_DAYS = 10
export const AUTO_LINK = 4
export const SUGGEST = 2

const emailOf = (from: string | null) => (from?.match(/<([^>]+)>/)?.[1] ?? (from?.includes('@') ? from : '') ?? '').trim().toLowerCase()

/**
 * Score and reasons for message × event. 0 when the message is outside the window
 * (10 days before the start to 10 days after the end).
 */
/** Calendar's own mail about a meeting (accept/decline/updates) is not material for it. */
export const isCalendarNotice = (subject: string) => /^(accepted|declined|tentative(ly accepted)?|updated invitation|invitation|new event|canceled event|cancelled event|event canceled)\b/i.test(subject.trim())

export type ScoreOptions = {
  senderAlreadyLinked?: boolean
  /** Words from many meeting titles in the window; they barely distinguish one meeting from another */
  commonWords?: Set<string>
  /** Your own name and organisation: they appear everywhere and mean nothing for matching */
  ownWords?: Set<string>
}

export function scoreLink(m: ScoreMessage, e: ScoreEvent, o: ScoreOptions = {}): { score: number; reasons: string[]; when: 'before' | 'during' | 'after' } {
  const t = new Date(m.observedAt).getTime()
  const start = new Date(e.start).getTime()
  const end = new Date(e.end).getTime()
  const when = t < start ? 'before' : t > end ? 'after' : 'during'
  if (t < start - BEFORE_DAYS * 86_400_000 || t > end + AFTER_DAYS * 86_400_000) return { score: 0, reasons: [], when }

  const reasons: string[] = []
  let score = 0
  const sender = emailOf(m.from)
  const [local = '', domain = ''] = sender.split('@')
  const own = o.ownWords ?? new Set<string>()
  const common = o.commonWords ?? new Set<string>()
  const titleWords = new Set([...words(e.title)].filter((w) => !own.has(w) && ![...own].some((x) => x.length >= 5 && (w.includes(x) || x.includes(w)))))
  const weight = (w: string) => (common.has(w) ? 0.5 : 1.5)
  const text = `${m.subject} ${m.snippet} ${m.from ?? ''}`
  const textWords = words(text)
  // A title word in the subject is strong; one only in the body or sender name (signatures, quoted
  // headers) counts half
  const subjectWords = words(m.subject)

  if (isCalendarNotice(m.subject)) return { score: 0, reasons: [], when }
  // Being invited is common for colleagues (they are on every internal meeting): supportive, not decisive
  if (sender && e.attendeeEmails.includes(sender)) { score += e.attendeeEmails.length <= 4 ? 2 : 1; reasons.push('the sender is invited') }
  if (sender && e.organizer && e.organizer.toLowerCase() === sender) { score += 1; reasons.push('the sender organised it') }
  const attendeeDomains = new Set(e.attendeeEmails.map((a) => a.split('@')[1]).filter((d): d is string => !!d && !/^(gmail|googlemail|outlook|hotmail|yahoo|icloud|msn|live|aol)\./.test(d)))
  if (domain && attendeeDomains.has(domain) && !e.attendeeEmails.includes(sender)) { score += 1.5; reasons.push(`from ${domain}`) }

  const shared = [...titleWords].filter((w) => textWords.has(w))
  if (shared.length) { score += Math.min(3, shared.reduce((a, w) => a + weight(w) * (subjectWords.has(w) ? 1 : 0.5), 0)); reasons.push(`mentions “${shared.slice(0, 3).join(' ')}”`) }
  // Separate evidence from the text: the sender's own address carries the organisation's name
  // A word embedded in a personal address or a domain (cyndyhhlm@, @hishealinglight.org) names the
  // organisation; a mailbox that is just the word (board@, team@) is a generic role address.
  const domainLabel = domain.split('.')[0] ?? ''
  const inAddress = [...titleWords].filter((w) => w.length >= 4 && !common.has(w) && ((local.includes(w) && local !== w) || domainLabel.includes(w)))
  const roleBox = [...titleWords].find((w) => local === w)
  if (inAddress.length) { score += 2.5; reasons.push(`sender address contains “${inAddress[0]}”`) }
  else if (roleBox) { score += 0.5; reasons.push(`from a ${roleBox}@ address`) }
  const acr = acronyms(`${m.subject} ${m.snippet} ${(m.from ?? '').replace(/<[^>]*>/g, '')}`)
  const viaAcronym = [...titleWords].filter((w) => acr.has(w) && !shared.includes(w) && !inAddress.includes(w))
  if (viaAcronym.length) { score += 1.5; reasons.push(`spells out “${viaAcronym[0]!.toUpperCase()}”`) }
  const tagHit = m.tags.find((tg) => titleWords.has(tg.toLowerCase()))
  if (tagHit) { score += 2; reasons.push(`tagged ${tagHit}`) }
  if (when === 'before' && new RegExp(`\\b${WEEKDAYS[e.weekday]}\\b`, 'i').test(text)) { score += 1; reasons.push(`mentions ${WEEKDAYS[e.weekday]![0]!.toUpperCase()}${WEEKDAYS[e.weekday]!.slice(1)}`) }
  // Coherence only adds to real evidence; it never makes a match on its own
  if (o.senderAlreadyLinked && score >= 2) { score += 2; reasons.push('same sender as other material for this meeting') }

  // Signals only count close to the meeting; far ends of the window are damped
  const days = when === 'before' ? (start - t) / 86_400_000 : when === 'after' ? (t - end) / 86_400_000 : 0
  if (days > 7) score *= 0.75
  return { score: Math.round(score * 10) / 10, reasons, when }
}

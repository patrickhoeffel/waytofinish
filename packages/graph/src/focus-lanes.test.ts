import { describe, expect, it } from 'vitest'
import { laneOrder, looksLikeAsk, looksTransactional, score, span, type MessageFacts } from './focus-lanes'

const NOW = Date.parse('2026-10-12T15:00:00Z')
const hoursAgo = (h: number) => new Date(NOW - h * 3_600_000).toISOString()
const inHours = (h: number) => new Date(NOW + h * 3_600_000).toISOString()
const msg = (o: Partial<MessageFacts> = {}): MessageFacts => ({
  kind: 'message', importance: null, senderTier: 'sometimes', bulk: false, fromMe: false, direct: false, unread: true,
  asks: false, hasOpenTasks: false, inProject: false, at: hoursAgo(2), ...o,
})

describe('focus lanes: messages', () => {
  it('ignored senders and threads triaged ignore go to Skip, never a lane', () => {
    expect(score(msg({ senderTier: 'ignore' }), NOW)).toMatchObject({ lane: 'skip', reasons: ['Ignored sender'] })
    expect(score(msg({ importance: 'ignore', senderTier: 'important' }), NOW)).toMatchObject({ lane: 'skip', reasons: ['Triaged as ignore'] })
    // A thread you marked important still counts, even from an ignored sender
    expect(score(msg({ senderTier: 'ignore', importance: 'important', asks: true }), NOW).lane).toBe('reply')
  })
  it('Reply: a person asking you something, not bulk, not your own last word', () => {
    expect(score(msg({ asks: true }), NOW)).toMatchObject({ lane: 'reply', reasons: ['Waiting 2h'] })
    expect(score(msg({ direct: true }), NOW).lane).toBe('reply')
    expect(score(msg({ asks: true, bulk: true }), NOW).lane).not.toBe('reply')
    expect(score(msg({ asks: true, fromMe: true }), NOW)).toMatchObject({ lane: 'skip', reasons: ['You wrote last'] })
  })
  it('Now: an important person waiting more than a day for a reply', () => {
    const s = score(msg({ senderTier: 'important', asks: true, at: hoursAgo(30) }), NOW)
    expect(s.lane).toBe('now')
    expect(s.importance).toBeGreaterThanOrEqual(0.7)
    expect(s.urgency).toBeGreaterThanOrEqual(0.7)
    // The same ask from a sometimes sender waits in Reply
    expect(score(msg({ asks: true, at: hoursAgo(30) }), NOW).lane).toBe('reply')
  })
  it('Read: worth reading from kept senders; Glance: bulk or unknown senders', () => {
    expect(score(msg({ senderTier: 'important' }), NOW).lane).toBe('read')
    expect(score(msg({ senderTier: 'sometimes' }), NOW).lane).toBe('read')
    expect(score(msg({ senderTier: 'sometimes', bulk: true }), NOW)).toMatchObject({ lane: 'glance', reasons: ['Automated'] })
    expect(score(msg({ senderTier: null }), NOW).lane).toBe('glance')
  })
  it('calendar notices never ask for a reply', () => {
    expect(score(msg({ notice: true, asks: true, senderTier: 'important' }), NOW)).toMatchObject({ lane: 'skip', reasons: ['Calendar notice'] })
  })
  it('old, already read, and task-covered threads leave the lanes', () => {
    expect(score(msg({ at: hoursAgo(24 * 15) }), NOW).lane).toBe('skip')
    expect(score(msg({ at: hoursAgo(24 * 8) }), NOW)).toMatchObject({ lane: 'skip', reasons: ['Older than a week'] })
    expect(score(msg({ unread: false }), NOW)).toMatchObject({ lane: 'skip', reasons: ['Already read'] })
    expect(score(msg({ unread: false, senderTier: 'important' }), NOW).lane).toBe('read')
    expect(score(msg({ hasOpenTasks: true, asks: true }), NOW)).toMatchObject({ lane: 'skip', reasons: ['Covered by its tasks'] })
  })
})

describe('focus lanes: tasks and meetings', () => {
  const task = (o: Partial<Parameters<typeof score>[0] & { kind: 'task' }> = {}) => ({ kind: 'task' as const, status: 'open' as const, priority: 0, role: 'task' as const, due: null, inProject: false, iOwe: false, ...o })
  it('Do: open tasks, prep and follow-ups', () => {
    expect(score(task(), NOW)).toMatchObject({ lane: 'do', reasons: ['To do'] })
    expect(score(task({ role: 'prep', due: inHours(30) }), NOW).reasons).toEqual(['Due in 30h', 'Prep'])
    expect(score(task({ status: 'proposed' }), NOW).reasons).toContain('Suggested')
  })
  it('Now: overdue or due within a day, and important (high priority or yours to deliver)', () => {
    expect(score(task({ priority: 1, due: hoursAgo(3) }), NOW)).toMatchObject({ lane: 'now', urgency: 1, reasons: ['Overdue 3h', 'High priority'] })
    expect(score(task({ iOwe: true, due: inHours(5) }), NOW).lane).toBe('now')
    // Overdue but ordinary stays in Do; a suggestion never jumps to Now
    expect(score(task({ due: hoursAgo(3) }), NOW).lane).toBe('do')
    expect(score(task({ priority: 2, due: hoursAgo(3), status: 'proposed' }), NOW).lane).toBe('do')
  })
  it('meetings: Now within two hours or in progress, Do later today, gone once ended', () => {
    const m = (startH: number, endH: number) => ({ kind: 'meeting' as const, start: inHours(startH), end: inHours(endH), attendees: 3 })
    expect(score(m(0.75, 1.75), NOW)).toMatchObject({ lane: 'now', reasons: ['Meeting in 45 min'] })
    expect(score(m(-0.5, 0.5), NOW)).toMatchObject({ lane: 'now', reasons: ['In progress'] })
    expect(score(m(5, 6), NOW).lane).toBe('do')
    expect(score(m(-2, -1), NOW).lane).toBe('skip')
    expect(score(m(30, 31), NOW).lane).toBe('skip')
  })
})

describe('focus helpers', () => {
  it('spots questions and requests', () => {
    expect(looksLikeAsk('Can you send the deck?')).toBe(true)
    expect(looksLikeAsk('Could you review the attached')).toBe(true)
    expect(looksLikeAsk('Your receipt from Porkbun')).toBe(false)
    // Automated notices say please and review; that alone is not a request
    expect(looksLikeAsk('Please review this new sign-in to your account')).toBe(false)
  })
  it('spots transactional mail', () => {
    expect(looksTransactional('Your Black Hills Energy payment was received')).toBe(true)
    expect(looksTransactional('porkbun.com | account security notice - successful login')).toBe(true)
    expect(looksTransactional('Account activity: New login from Airbnb App')).toBe(true)
    expect(looksTransactional('Re: One-Pager for Hy-Vee')).toBe(false)
  })
  it('orders a lane by importance and urgency, newest first on ties', () => {
    const a = { importance: 0.9, urgency: 0.4, at: hoursAgo(5) }, b = { importance: 0.5, urgency: 0.5, at: hoursAgo(1) }
    expect([b, a].sort(laneOrder)[0]).toBe(a)
    const c = { ...b, at: hoursAgo(9) }
    expect([c, b].sort(laneOrder)[0]).toBe(b)
  })
  it('formats spans', () => {
    expect(span(45 * 60_000)).toBe('45 min')
    expect(span(30 * 3_600_000)).toBe('30h')
    expect(span(3 * 86_400_000)).toBe('3 days')
  })
})

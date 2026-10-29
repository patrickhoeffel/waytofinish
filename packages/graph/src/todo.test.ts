import { describe, expect, it } from 'vitest'
import type { CommitmentView } from '@weftotum/schema'
import { score, type MessageFacts } from './focus-lanes'
import type { DraftExtra } from './focus'
import { buildTodo, firstName, groupTodo, isHandled, weekWindow, type TodoSource } from './todo'

const NOW = new Date('2026-10-12T15:00:00Z') // 9 AM in Denver
const TZ = 'America/Denver'
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString()
const inHours = (h: number) => new Date(NOW.getTime() + h * 3_600_000).toISOString()
let n = 0
const uuid = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`
const queues = { system: 'mail:acct', person: null, project: null, tag: null }

const facts = (o: Partial<MessageFacts> = {}): MessageFacts => ({
  kind: 'message', importance: null, senderTier: 'sometimes', bulk: false, fromMe: false, direct: false, unread: true,
  asks: false, hasOpenTasks: false, inProject: false, at: hoursAgo(2), ...o,
})
function message(o: Partial<MessageFacts> = {}, extra: Partial<DraftExtra> = {}): TodoSource {
  const f = facts(o)
  const id = uuid()
  return { id: `m:${id}`, type: 'message', title: extra.subject ?? 'Q3 deck', at: f.at, due: null, ...score(f, NOW.getTime()), queues, refs: { messageId: id }, facts: f,
    extra: { subject: 'Q3 deck', senderName: 'Carter Kaough', observedAt: f.at, openTaskTitles: [], groupKey: 'acct:me', ...extra } }
}
const view = (o: Partial<CommitmentView>): CommitmentView => ({
  id: uuid(), title: 'Send Carter the key', summary: null, status: 'open', dueAt: null, startsAt: null, endsAt: null, isAllDay: false, priority: 0,
  updatedAt: hoursAgo(5), kind: 'task', meetingId: null, meetingTitle: null, ...o,
})
function task(o: Partial<CommitmentView> = {}, extra: Partial<DraftExtra> = {}): TodoSource {
  const t = view(o)
  const s = score({ kind: 'task', status: t.status as 'open', priority: t.priority, role: t.kind === 'prep' || t.kind === 'followup' ? t.kind : 'task', due: t.dueAt, inProject: false, iOwe: extra.direction === 'i_owe' }, NOW.getTime())
  return { id: `t:${t.id}`, type: 'task', title: t.title, at: t.dueAt ?? t.updatedAt, due: t.dueAt, ...s, queues, refs: { taskId: t.id, ...(t.meetingId ? { meetingId: t.meetingId } : {}) }, extra: { task: t, groupKey: 'acct:me', ...extra } }
}
function meeting(start: string, end: string, o: Partial<CommitmentView> = {}): TodoSource {
  const t = view({ kind: 'meeting', title: 'HHLM Board', startsAt: start, endsAt: end, dueAt: start, meetingId: uuid(), ...o })
  const s = score({ kind: 'meeting', start, end, attendees: 6 }, NOW.getTime())
  return { id: `t:${t.id}`, type: 'meeting', title: t.title, at: start, due: start, ...s, queues: { ...queues, system: 'cal:acct' }, refs: { taskId: t.id, meetingId: t.meetingId! }, extra: { task: t, joinUrl: 'https://meet.google.com/x', groupKey: 'acct:me' } }
}
const build = (ds: TodoSource[]) => buildTodo(ds, { now: NOW, tz: TZ })

describe('to-do: threads', () => {
  it('a thread becomes zero or one item, by what it asks', () => {
    const items = build([message({ asks: true }), message({ senderTier: 'important' }), message({ bulk: true }), message({ senderTier: 'ignore', asks: true })])
    expect(items.map((i) => i.verb).sort()).toEqual(['read', 'reply'])
    expect(new Set(items.map((i) => i.id)).size).toBe(items.length)
  })
  it('Reply implies reading: "Reply to <first name>: <subject>", why says who is waiting', () => {
    const [i] = build([message({ asks: true, at: hoursAgo(50) })])
    expect(i).toMatchObject({ verb: 'reply', combined: 'read+reply', title: 'Reply to Carter: Q3 deck', group: 'today' })
    expect(i!.why[0]).toBe('Carter is waiting 2 days')
  })
  it('Read: worth reading from kept senders; Glance (FYI, bulk, unknown senders) is not a task', () => {
    expect(build([message({ senderTier: 'important' })])[0]).toMatchObject({ verb: 'read', title: 'Read: Q3 deck' })
    expect(build([message({ senderTier: null })])).toEqual([])
    expect(build([message({ senderTier: 'sometimes', bulk: true })])).toEqual([])
  })
  it('threads you wrote last and calendar notices are not tasks', () => {
    expect(build([message({ asks: true, fromMe: true }), message({ notice: true, senderTier: 'important' })])).toEqual([])
  })
  it('an open commitment covers reading the thread, but not a reply it still needs', () => {
    expect(build([message({ senderTier: 'important', hasOpenTasks: true }, { openTaskTitles: ['Send Carter the key'] })])).toEqual([])
    const kept = build([message({ asks: true, hasOpenTasks: true }, { openTaskTitles: ['Send Carter the key'] })])
    expect(kept.map((i) => i.verb)).toEqual(['reply'])
    // When the commitment is itself the reply, no duplicate
    expect(build([message({ asks: true, hasOpenTasks: true }, { openTaskTitles: ['Reply to Carter about the key'] })])).toEqual([])
  })
  it('handled threads drop out, and a newer message reopens them', () => {
    expect(build([message({ asks: true }, { handledAt: hoursAgo(1), handledAs: 'read' })])).toEqual([])
    expect(build([message({ asks: true }, { handledAt: hoursAgo(3), handledAs: 'read' })]).map((i) => i.verb)).toEqual(['reply'])
    expect(isHandled({ handledAt: hoursAgo(1), observedAt: hoursAgo(2) })).toBe(true)
    expect(isHandled({ handledAt: hoursAgo(3), observedAt: hoursAgo(2) })).toBe(false)
  })
  it('an important person waiting over a day is Now; reads from earlier days are Later', () => {
    expect(build([message({ senderTier: 'important', asks: true, at: hoursAgo(30) })])[0]!.group).toBe('now')
    expect(build([message({ senderTier: 'important', at: hoursAgo(40) })])[0]!.group).toBe('later')
    expect(build([message({ senderTier: 'important', at: hoursAgo(1) })])[0]!.group).toBe('today')
  })
  it('chat: "Read Dana\'s message: …" and quick', () => {
    const [i] = build([message({ senderTier: 'important' }, { chat: true, senderName: 'Dana Ruiz', snippet: 'Deck is in the folder' })])
    expect(i).toMatchObject({ title: "Read Dana's message: Deck is in the folder", size: 'quick' })
  })
})

describe('to-do: tasks', () => {
  it('Do is the commitment title as-is; overdue or due today is Today; dated later this week is the week group', () => {
    const items = build([task({ title: 'Send Carter the key', dueAt: hoursAgo(5) }), task({ title: 'Plan offsite', dueAt: inHours(72) }), task({ title: 'Call mom', dueAt: inHours(4) })])
    expect(items.find((i) => i.title === 'Send Carter the key')).toMatchObject({ verb: 'do', group: 'today' })
    expect(items.find((i) => i.title === 'Plan offsite')!.group).toBe('week')
    expect(items.find((i) => i.title === 'Call mom')!.group).toBe('today')
  })
  it('suggested tasks show as Do with a Suggested chip, below accepted ones in the same group', () => {
    const items = groupTodo(build([task({ title: 'Suggested', status: 'proposed', dueAt: inHours(2) }), task({ title: 'Accepted', dueAt: inHours(5) })]))
    const today = items.find((g) => g.key === 'today')!.items
    expect(today.map((i) => i.title)).toEqual(['Accepted', 'Suggested'])
    expect(today[1]).toMatchObject({ suggested: true })
    expect(today[1]!.why[0]).toBe('Suggested')
  })
  it('owed to you: Waiting, quietly; overdue becomes a Nudge', () => {
    const items = build([
      task({ title: 'Dana to send signed NDA', dueAt: inHours(48) }, { direction: 'owed_to_me', counterpart: 'Dana Ruiz' }),
      task({ title: 'Jeff to share the terms', dueAt: hoursAgo(30) }, { direction: 'owed_to_me', counterpart: 'Jeff Williams' }),
    ])
    expect(items.find((i) => i.title.startsWith('Waiting'))).toMatchObject({ verb: 'nudge', group: 'waiting', title: 'Waiting on Dana: send signed NDA' })
    expect(items.find((i) => i.title.startsWith('Nudge'))).toMatchObject({ verb: 'nudge', group: 'today', title: 'Nudge Jeff: share the terms' })
  })
})

describe('to-do: meetings', () => {
  it('Attend: meetings today and tomorrow; ended or later ones are not tasks', () => {
    const items = build([meeting(inHours(4), inHours(5)), meeting(inHours(28), inHours(29)), meeting(hoursAgo(3), hoursAgo(2)), meeting(inHours(80), inHours(81))])
    expect(items.map((i) => [i.verb, i.group])).toEqual([['attend', 'today'], ['attend', 'tomorrow']])
    expect(items[0]).toMatchObject({ title: 'Attend HHLM Board', joinUrl: 'https://meet.google.com/x' })
  })
  it('in progress or within two hours is Now', () => {
    expect(build([meeting(hoursAgo(0.5), inHours(0.5))])[0]).toMatchObject({ group: 'now', why: ['In progress'] })
    expect(build([meeting(inHours(1), inHours(2))])[0]!.group).toBe('now')
  })
  it('light prep folds into "Prep for and attend"; prep with a deliverable stays its own Prepare item', () => {
    const m = meeting(inHours(5), inHours(6))
    const mid = m.refs.meetingId!
    const light = task({ title: 'Read the materials for HHLM Board', kind: 'prep', meetingId: mid, checklist: [{ documentId: uuid(), label: 'Report', done: false }] }, { extractedBy: 'materials' })
    const review = task({ title: 'Review the agenda', kind: 'prep', meetingId: mid, status: 'proposed' }, { extractedBy: 'meeting-prep' })
    const deliverable = task({ title: 'Draft the Q3 deck', kind: 'prep', meetingId: mid, dueAt: inHours(3) }, { extractedBy: 'meeting-prep' })
    const items = build([m, light, review, deliverable])
    const attend = items.find((i) => i.verb === 'attend')!
    expect(attend).toMatchObject({ title: 'Prep for and attend HHLM Board', combined: 'prep+attend' })
    expect(attend.refs.prepTaskIds?.sort()).toEqual([light.refs.taskId, review.refs.taskId].sort())
    expect(items.filter((i) => i.verb === 'prepare').map((i) => i.title)).toEqual(['Draft the Q3 deck'])
  })
  it('prep for a meeting that is over is a missed loop, not a to-do', () => {
    const past = meeting(hoursAgo(30), hoursAgo(29))
    const pid = past.extra!.task!.meetingId!
    const mine = task({ title: 'Talk to Sanjay about the talk track', kind: 'prep', meetingId: pid, dueAt: hoursAgo(31) })
    const deck = task({ title: 'Draft the Q3 deck', kind: 'prep', meetingId: pid, dueAt: hoursAgo(31) }, { extractedBy: 'meeting-prep' })
    // Gone from the calendar entirely, and a day past due
    const orphan = task({ title: 'Prep the board pack', kind: 'prep', meetingId: uuid(), dueAt: hoursAgo(30) })
    // Gone from the calendar but due later today: still a to-do
    const pending = task({ title: 'Prep the agenda', kind: 'prep', meetingId: uuid(), dueAt: inHours(2) })
    const items = build([past, mine, deck, orphan, pending])
    expect(items.filter((i) => i.verb === 'prepare').map((i) => i.title)).toEqual(['Prep the agenda'])
  })

  it('prep you typed yourself is never folded away', () => {
    const m = meeting(inHours(5), inHours(6))
    const typed = task({ title: 'Review my notes', kind: 'prep', meetingId: m.refs.meetingId! })
    const items = build([m, typed])
    expect(items.find((i) => i.verb === 'attend')!.title).toBe('Attend HHLM Board')
    expect(items.find((i) => i.verb === 'prepare')!.title).toBe('Review my notes')
  })
})

describe('to-do: order', () => {
  it('groups are Now, Today, Tomorrow, the week, Upcoming, Later, Waiting; within a group the most urgent first', () => {
    const groups = groupTodo(build([task({ title: 'Later one', dueAt: inHours(9 * 24) }), task({ title: 'Tomorrow one', dueAt: inHours(26) }), task({ title: 'Soon', dueAt: inHours(2) }), task({ title: 'Sooner', dueAt: inHours(1) })]))
    expect(groups.map((g) => g.key)).toEqual(['now', 'today', 'tomorrow', 'week', 'upcoming', 'later', 'waiting'])
    expect(groups.find((g) => g.key === 'tomorrow')!.items.map((i) => i.title)).toEqual(['Tomorrow one'])
    expect(groups.find((g) => g.key === 'upcoming')!.items.map((i) => i.title)).toEqual(['Later one'])
    expect(groups.find((g) => g.key === 'today')!.items.map((i) => i.title)).toEqual(['Sooner', 'Soon'])
  })
  it('the week group: Sun–Wed the rest of this week ("This Week"), Thu–Sat through next week ("Next Week")', () => {
    // Oct 25 2026 is a Sunday
    expect(weekWindow('2026-10-25')).toEqual({ label: 'This Week', end: '2026-10-31' })
    expect(weekWindow('2026-10-28')).toEqual({ label: 'This Week', end: '2026-10-31' }) // Wednesday
    expect(weekWindow('2026-10-29')).toEqual({ label: 'Next Week', end: '2026-11-07' }) // Thursday
    expect(weekWindow('2026-10-31')).toEqual({ label: 'Next Week', end: '2026-11-07' }) // Saturday
  })
  it('dated items: Tomorrow, the week group, then Upcoming; Later holds only undated items', () => {
    // NOW is Monday Oct 12, 9 AM Denver; the week group runs through Saturday Oct 17
    const items = build([
      task({ title: 'Tomorrow one', dueAt: inHours(26) }),
      task({ title: 'Thursday one', dueAt: inHours(3 * 24 + 2) }),
      task({ title: 'Saturday one', dueAt: inHours(5 * 24 + 2) }),
      task({ title: 'Next week one', dueAt: inHours(8 * 24) }),
      task({ title: 'Someday' }),
    ])
    const g = (t: string) => items.find((i) => i.title === t)!.group
    expect([g('Tomorrow one'), g('Thursday one'), g('Saturday one'), g('Next week one'), g('Someday')]).toEqual(['tomorrow', 'week', 'week', 'upcoming', 'later'])
  })
  it('first names from display names and addresses', () => {
    expect(firstName('Carter Kaough')).toBe('Carter')
    expect(firstName('dana.ruiz@example.com')).toBe('Dana')
    expect(firstName(null)).toBe('them')
  })
})

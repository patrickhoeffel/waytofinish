import { describe, expect, it } from 'vitest'
import { calendarEvents, dedupeEvents } from './calendar-rest'

const json = (b: unknown) => new Response(JSON.stringify(b), { headers: { 'content-type': 'application/json' } })

describe('Calendar REST', () => {
  it('reads selected calendars, expands recurrences, and skips declined and cancelled events', async () => {
    const urls: string[] = []
    const fetchFn = async (input: string | URL) => {
      const u = new URL(input.toString()); urls.push(u.toString())
      if (u.pathname.endsWith('/calendarList')) return json({ items: [
        { id: 'pat@x.test', summary: 'pat@x.test', primary: true, backgroundColor: '#9fc6e7' },
        { id: 'holidays', summary: 'Holidays', selected: false },
      ] })
      return json({ items: [
        { id: 'e1', iCalUID: 'u1', summary: 'Board call', start: { dateTime: '2026-10-08T15:00:00-05:00' }, end: { dateTime: '2026-10-08T16:00:00-05:00' }, hangoutLink: 'https://meet.google.com/x', attendees: [{ self: true, responseStatus: 'accepted', email: 'pat@x.test' }, {}], htmlLink: 'https://calendar.google.com/e1',
          description: '<p>Please read the <b>Q3 deck</b> first&nbsp;&amp; bring numbers.</p>', organizer: { email: 'Dana@X.test' }, recurringEventId: 'r1' },
        { id: 'e5', summary: 'Pricing review', start: { dateTime: '2026-10-08T18:00:00Z' }, end: { dateTime: '2026-10-08T19:00:00Z' }, attendees: [{ self: true, email: 'pat@x.test' }, { email: 'Sam@X.test' }, { email: 'room@resource.test', resource: true }], description: 'x'.repeat(5000) },
        { id: 'e2', summary: 'Declined thing', start: { dateTime: '2026-10-08T17:00:00Z' }, end: { dateTime: '2026-10-08T18:00:00Z' }, attendees: [{ self: true, responseStatus: 'declined' }] },
        { id: 'e3', status: 'cancelled' },
        { id: 'e4', summary: 'Offsite', start: { date: '2026-10-09' }, end: { date: '2026-10-10' } },
      ] })
    }
    const ev = await calendarEvents({ token: 't', account: 'pat@x.test', from: new Date('2026-10-05T00:00:00Z'), to: new Date('2026-10-12T00:00:00Z'), fetchFn })
    expect(urls.filter((x) => x.includes('/events'))).toHaveLength(1)
    const q = new URL(urls[1]!).searchParams
    expect(q.get('singleEvents')).toBe('true')
    expect(ev.map((e) => e.title)).toEqual(['Board call', 'Pricing review', 'Offsite'])
    expect(ev[0]).toMatchObject({ description: 'Please read the Q3 deck first & bring numbers.', organizer: 'dana@x.test', recurring: true, attendeeEmails: [] })
    expect(ev[1]).toMatchObject({ attendeeEmails: ['sam@x.test'], organizer: null, recurring: false })
    expect(ev[1]!.description).toHaveLength(4000)
    expect(ev[0]).toMatchObject({ start: '2026-10-08T20:00:00.000Z', allDay: false, meetUrl: 'https://meet.google.com/x?authuser=pat%40x.test', attendees: 2, response: 'accepted', calendar: { account: 'pat@x.test', color: '#9fc6e7' } })
    expect(ev[2]).toMatchObject({ start: '2026-10-09', end: '2026-10-10', allDay: true, description: null })
  })

  it('prefers your own calendar over a colleague\'s shared one for the same meeting', () => {
    const base = { title: 'Sync', end: 'e', allDay: false, location: null, url: null, meetUrl: null, attendees: 2, description: null, attendeeEmails: [], organizer: null, recurring: false, iCalUID: 'u', start: '2026-10-08T15:00:00.000Z', response: 'accepted' as const }
    const out = dedupeEvents([
      { ...base, id: 'theirs', calendar: { id: 'dana', name: 'Dana', account: 'a', color: null, owned: false } },
      { ...base, id: 'mine', response: 'needsAction', calendar: { id: 'me', name: 'Me', account: 'a', color: null, owned: true } },
    ])
    expect(out.map((e) => e.id)).toEqual(['mine'])
  })

  it('keeps one copy of a meeting that appears on two calendars', () => {
    const base = { title: 'Sync', end: 'e', allDay: false, location: null, url: null, meetUrl: null, attendees: 2, calendar: { id: 'c', name: 'c', account: 'a', color: null, owned: true }, description: null, attendeeEmails: [], organizer: null, recurring: false }
    const out = dedupeEvents([
      { ...base, id: 'a:1', iCalUID: 'u', start: '2026-10-08T15:00:00.000Z', response: 'needsAction' },
      { ...base, id: 'b:1', iCalUID: 'u', start: '2026-10-08T15:00:00.000Z', response: 'accepted' },
      { ...base, id: 'b:2', iCalUID: 'u', start: '2026-10-09T15:00:00.000Z', response: 'accepted' },
    ])
    expect(out.map((e) => e.id)).toEqual(['b:1', 'b:2'])
  })
})

describe('calendarEvents reads only your own calendars', () => {
  it('skips colleagues, shared and holiday calendars, even with owner rights on them', async () => {
    const calls: string[] = []
    const cal = (id: string, extra: Record<string, unknown> = {}) => ({ id, summary: id, selected: true, accessRole: 'reader', ...extra })
    const fetchFn = (async (url: string) => {
      calls.push(url)
      if (url.includes('/calendarList')) return new Response(JSON.stringify({ items: [
        cal('pat@example.com', { primary: true, accessRole: 'owner' }),
        cal('abc@group.calendar.google.com', { accessRole: 'owner', dataOwner: 'Pat@Example.com', summary: 'Family (mine)' }),
        cal('dana@example.com', { accessRole: 'owner' }),
        cal('team@group.calendar.google.com', { accessRole: 'writer', dataOwner: 'boss@example.com' }),
        cal('en.usa#holiday@group.v.calendar.google.com'),
        cal('hidden@group.calendar.google.com', { accessRole: 'owner', dataOwner: 'pat@example.com', hidden: true }),
      ] }))
      const id = decodeURIComponent(url.split('/calendars/')[1]!.split('/events')[0]!)
      return new Response(JSON.stringify({ items: [{ id: 'e1', summary: `on ${id}`, start: { dateTime: '2026-10-12T15:00:00Z' }, end: { dateTime: '2026-10-12T16:00:00Z' } }] }))
    }) as unknown as typeof fetch
    const events = await calendarEvents({ token: 't', account: 'pat@example.com', from: new Date('2026-10-12T00:00:00Z'), to: new Date('2026-10-13T00:00:00Z'), fetchFn })
    expect(events.map((e) => e.calendar.id).sort()).toEqual(['abc@group.calendar.google.com', 'pat@example.com'])
    expect(events.every((e) => e.calendar.owned)).toBe(true)
    // Other people's calendars are never even fetched
    expect(calls.filter((u) => u.includes('/events')).length).toBe(2)
    expect(calls.some((u) => u.includes(encodeURIComponent('dana@example.com') + '/events'))).toBe(false)
  })
})

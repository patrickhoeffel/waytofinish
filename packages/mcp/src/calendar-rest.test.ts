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
        { id: 'e1', iCalUID: 'u1', summary: 'Board call', start: { dateTime: '2026-10-08T15:00:00-05:00' }, end: { dateTime: '2026-10-08T16:00:00-05:00' }, hangoutLink: 'https://meet.google.com/x', attendees: [{ self: true, responseStatus: 'accepted' }, {}], htmlLink: 'https://calendar.google.com/e1' },
        { id: 'e2', summary: 'Declined thing', start: { dateTime: '2026-10-08T17:00:00Z' }, end: { dateTime: '2026-10-08T18:00:00Z' }, attendees: [{ self: true, responseStatus: 'declined' }] },
        { id: 'e3', status: 'cancelled' },
        { id: 'e4', summary: 'Offsite', start: { date: '2026-10-09' }, end: { date: '2026-10-10' } },
      ] })
    }
    const ev = await calendarEvents({ token: 't', account: 'pat@x.test', from: new Date('2026-10-05T00:00:00Z'), to: new Date('2026-10-12T00:00:00Z'), fetchFn })
    expect(urls.filter((x) => x.includes('/events'))).toHaveLength(1)
    const q = new URL(urls[1]!).searchParams
    expect(q.get('singleEvents')).toBe('true')
    expect(ev.map((e) => e.title)).toEqual(['Board call', 'Offsite'])
    expect(ev[0]).toMatchObject({ start: '2026-10-08T20:00:00.000Z', allDay: false, meetUrl: 'https://meet.google.com/x', attendees: 2, response: 'accepted', calendar: { account: 'pat@x.test', color: '#9fc6e7' } })
    expect(ev[1]).toMatchObject({ start: '2026-10-09', end: '2026-10-10', allDay: true })
  })

  it('keeps one copy of a meeting that appears on two calendars', () => {
    const base = { title: 'Sync', end: 'e', allDay: false, location: null, url: null, meetUrl: null, attendees: 2, calendar: { id: 'c', name: 'c', account: 'a', color: null } }
    const out = dedupeEvents([
      { ...base, id: 'a:1', iCalUID: 'u', start: '2026-10-08T15:00:00.000Z', response: 'needsAction' },
      { ...base, id: 'b:1', iCalUID: 'u', start: '2026-10-08T15:00:00.000Z', response: 'accepted' },
      { ...base, id: 'b:2', iCalUID: 'u', start: '2026-10-09T15:00:00.000Z', response: 'accepted' },
    ])
    expect(out.map((e) => e.id)).toEqual(['b:1', 'b:2'])
  })
})

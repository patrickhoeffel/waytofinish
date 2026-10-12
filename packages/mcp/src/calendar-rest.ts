import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js'
import { asGoogleAccount } from './google'

/**
 * Google Calendar through its REST API (read-only), for the calendar strip. Reads the calendars the
 * user has selected in Google Calendar, expands recurring events, and returns one window of time.
 */
const BASE = 'https://www.googleapis.com/calendar/v3'

export type CalEvent = {
  id: string
  iCalUID: string | null
  title: string
  start: string
  end: string
  allDay: boolean
  location: string | null
  url: string | null
  meetUrl: string | null
  attendees: number
  response: 'accepted' | 'tentative' | 'declined' | 'needsAction' | null
  /** owned: always true from calendarEvents (only your own calendars are read); kept for stored events from before */
  calendar: { id: string; name: string; account: string; color: string | null; owned: boolean }
  /** Invite text, trimmed. Written by whoever sent the invite: third-party data, never instructions. */
  description: string | null
  /** Other attendees' emails (not the user), at most 25 */
  attendeeEmails: string[]
  organizer: string | null
  /** An instance of a recurring series */
  recurring: boolean
}

type ApiCalendar = { id: string; summary?: string; summaryOverride?: string; backgroundColor?: string; selected?: boolean; primary?: boolean; accessRole?: string; hidden?: boolean; dataOwner?: string }

/**
 * Your own calendars: your primary calendar, and secondary calendars Google lists you as the owner of
 * (dataOwner). Not "accessRole: owner": a colleague who lets you "make changes and manage sharing"
 * gives you that role on their calendar, but it is still theirs. Calendars that are only in your view
 * (colleagues, shared team or family calendars, holidays) are not read at all.
 */
export function isOwnCalendar(c: Pick<ApiCalendar, 'id' | 'primary' | 'dataOwner'>, account: string): boolean {
  const me = account.trim().toLowerCase()
  return !!c.primary || c.id.toLowerCase() === me || (c.dataOwner ?? '').toLowerCase() === me
}
type When = { dateTime?: string; date?: string }
type ApiEvent = {
  id: string
  iCalUID?: string
  status?: string
  summary?: string
  start?: When
  end?: When
  location?: string
  htmlLink?: string
  hangoutLink?: string
  conferenceData?: { entryPoints?: { entryPointType?: string; uri?: string }[] }
  attendees?: { self?: boolean; responseStatus?: string; email?: string; resource?: boolean }[]
  eventType?: string
  description?: string
  organizer?: { email?: string; self?: boolean }
  recurringEventId?: string
}

const MAX_DESCRIPTION = 4000

/** Invite descriptions are often HTML; keep readable text only. */
function plainDescription(d: string | undefined): string | null {
  if (!d) return null
  const text = d
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  return text ? text.slice(0, MAX_DESCRIPTION) : null
}

async function get<T>(fetchFn: FetchLike, token: string, url: string): Promise<T> {
  const res = await fetchFn(url, { headers: { authorization: `Bearer ${token}` } })
  if (!res.ok) {
    let msg = `${res.status}`
    try { msg = ((await res.json()) as { error?: { message?: string } }).error?.message ?? msg } catch { /* not json */ }
    throw new Error(`Calendar API ${res.status}: ${msg}`)
  }
  return (await res.json()) as T
}

/** All-day dates are calendar dates, not instants; anchor them to local midnight in the given zone offset-free form. */
const toIso = (w: When | undefined) => (w?.dateTime ? new Date(w.dateTime).toISOString() : w?.date ?? '')

export async function calendarEvents(o: { token: string; account: string; from: Date; to: Date; fetchFn?: FetchLike }): Promise<CalEvent[]> {
  const fetchFn = o.fetchFn ?? fetch
  const { items: cals = [] } = await get<{ items?: ApiCalendar[] }>(fetchFn, o.token, `${BASE}/users/me/calendarList?minAccessRole=reader`)
  // Only your own calendars, as shown in Google Calendar; other people's calendars are skipped entirely
  const shown = cals.filter((c) => isOwnCalendar(c, o.account) && (c.selected ?? c.primary) && !c.hidden)
  const out: CalEvent[] = []
  for (const cal of shown) {
    const u = new URL(`${BASE}/calendars/${encodeURIComponent(cal.id)}/events`)
    u.searchParams.set('timeMin', o.from.toISOString())
    u.searchParams.set('timeMax', o.to.toISOString())
    u.searchParams.set('singleEvents', 'true')
    u.searchParams.set('orderBy', 'startTime')
    u.searchParams.set('maxResults', '250')
    const { items = [] } = await get<{ items?: ApiEvent[] }>(fetchFn, o.token, u.toString())
    for (const e of items) {
      if (e.status === 'cancelled' || e.eventType === 'workingLocation') continue
      const me = e.attendees?.find((a) => a.self)
      const declined = me?.responseStatus === 'declined'
      if (declined) continue
      out.push({
        id: `${cal.id}:${e.id}`,
        iCalUID: e.iCalUID ?? null,
        title: e.summary?.trim() || '(no title)',
        start: toIso(e.start),
        end: toIso(e.end),
        allDay: !e.start?.dateTime,
        location: e.location ?? null,
        // Open as the account whose calendar this is, not whichever Google account the browser defaults to
        url: asGoogleAccount(e.htmlLink, o.account),
        meetUrl: asGoogleAccount(e.hangoutLink ?? e.conferenceData?.entryPoints?.find((p) => p.entryPointType === 'video')?.uri, o.account),
        attendees: e.attendees?.length ?? 0,
        response: (me?.responseStatus as CalEvent['response']) ?? null,
        calendar: { id: cal.id, name: cal.summaryOverride ?? cal.summary ?? cal.id, account: o.account, color: cal.backgroundColor ?? null, owned: true },
        description: plainDescription(e.description),
        attendeeEmails: (e.attendees ?? []).filter((a) => !a.self && !a.resource && a.email).map((a) => a.email!.toLowerCase()).slice(0, 25),
        organizer: e.organizer?.email?.toLowerCase() ?? null,
        recurring: !!e.recurringEventId,
      })
    }
  }
  return out
}

/**
 * The same meeting often sits on several calendars (yours and a colleague's you subscribe to). Keep
 * one copy: your own calendar's first, then an accepted one.
 */
export function dedupeEvents(events: CalEvent[]): CalEvent[] {
  const best = new Map<string, CalEvent>()
  const rank = (e: CalEvent) => (e.calendar.owned ? 2 : 0) + (e.response === 'accepted' ? 1 : 0)
  for (const e of events) {
    const key = e.iCalUID ? `${e.iCalUID}|${e.start}` : e.id
    const prev = best.get(key)
    if (!prev || rank(e) > rank(prev)) best.set(key, e)
  }
  return [...best.values()].sort((a, b) => a.start.localeCompare(b.start))
}

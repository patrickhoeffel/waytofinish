import { describe, expect, it } from 'vitest'
import { extractDue } from './due'

// Friday, Oct 30 2026, 10:00 AM in Denver (MDT, UTC-6)
const now = new Date('2026-10-30T16:00:00Z')
const tz = 'America/Denver'
const x = (title: string, at = now) => extractDue(title, { now: at, tz })
/** Wall-clock in Denver, as "YYYY-MM-DD HH:MM" */
const local = (iso: string) => new Date(iso).toLocaleString('sv-SE', { timeZone: tz }).slice(0, 16)
const due = (title: string, at = now) => { const r = x(title, at); return r ? { title: r.title, at: local(r.dueAt) } : null }

describe('extractDue', () => {
  it('takes "due by <day>" off the end, at close of business', () => {
    expect(due('Send Sue the board deck due by Friday')).toEqual({ title: 'Send Sue the board deck', at: '2026-10-30 17:00' })
    expect(due('Send Sue the board deck - Due by Monday')).toEqual({ title: 'Send Sue the board deck', at: '2026-11-02 17:00' })
    expect(due('Renew passport (due Nov 12)')).toEqual({ title: 'Renew passport', at: '2026-11-12 17:00' })
    expect(due('Renew passport, due on 11/12')).toEqual({ title: 'Renew passport', at: '2026-11-12 17:00' })
    expect(due('Renew passport due: 2026-11-12')).toEqual({ title: 'Renew passport', at: '2026-11-12 17:00' })
    expect(due('Renew passport deadline 12th November')).toEqual({ title: 'Renew passport', at: '2026-11-12 17:00' })
  })

  it('reads a time before or after the day', () => {
    expect(due('Call the bank due by tomorrow 3pm')).toEqual({ title: 'Call the bank', at: '2026-10-31 15:00' })
    expect(due('Call the bank due by 3:30 PM tomorrow')).toEqual({ title: 'Call the bank', at: '2026-10-31 15:30' })
    expect(due('Call the bank due by Monday at 9am')).toEqual({ title: 'Call the bank', at: '2026-11-02 09:00' })
    expect(due('Call the bank due Tue @ 14:00')).toEqual({ title: 'Call the bank', at: '2026-11-03 14:00' })
    expect(due('Call the bank due by noon Monday')).toEqual({ title: 'Call the bank', at: '2026-11-02 12:00' })
    expect(due('Call the bank due by EOD')).toEqual({ title: 'Call the bank', at: '2026-10-30 17:00' })
    expect(due('Call the bank due by end of day Wednesday')).toEqual({ title: 'Call the bank', at: '2026-11-04 17:00' })
    expect(due('Call the bank due tonight')).toEqual({ title: 'Call the bank', at: '2026-10-30 21:00' })
    expect(due('Call the bank due Fri, Nov 6 at 2pm')).toEqual({ title: 'Call the bank', at: '2026-11-06 14:00' })
  })

  it('a time alone is today, or tomorrow once it has passed', () => {
    expect(due('Call the bank due by 3pm')).toEqual({ title: 'Call the bank', at: '2026-10-30 15:00' })
    expect(due('Call the bank due by 9am')).toEqual({ title: 'Call the bank', at: '2026-10-31 09:00' })
  })

  it('understands relative days', () => {
    expect(due('Plan offsite due by next Friday')).toEqual({ title: 'Plan offsite', at: '2026-11-06 17:00' })
    expect(due('Plan offsite due by end of week')).toEqual({ title: 'Plan offsite', at: '2026-10-30 17:00' })
    expect(due('Plan offsite due by end of month')).toEqual({ title: 'Plan offsite', at: '2026-10-31 17:00' })
    expect(due('Plan offsite due in 2 weeks')).toEqual({ title: 'Plan offsite', at: '2026-11-13 17:00' })
    expect(due('Plan offsite due by next week')).toEqual({ title: 'Plan offsite', at: '2026-11-02 17:00' })
    expect(due('Plan offsite due today')).toEqual({ title: 'Plan offsite', at: '2026-10-30 17:00' })
  })

  it('a date without a year that is long past means next year', () => {
    expect(due('File taxes due by April 15')).toEqual({ title: 'File taxes', at: '2027-04-15 17:00' })
    expect(due('Expense report due 10/29')).toEqual({ title: 'Expense report', at: '2026-10-29 17:00' })
  })

  it('takes the phrase from the front or the middle too', () => {
    expect(due('Due by Monday: send the contract to Zazmic')).toEqual({ title: 'Send the contract to Zazmic', at: '2026-11-02 17:00' })
    expect(due('Send the contract due Monday to Zazmic')).toEqual({ title: 'Send the contract to Zazmic', at: '2026-11-02 17:00' })
  })

  it('keeps DST straight', () => {
    // Nov 1 2026 Denver falls back to MST (UTC-7)
    expect(x('Report due Nov 2 9am')!.dueAt).toBe('2026-11-02T16:00:00.000Z')
    expect(x('Report due Oct 31 9am')!.dueAt).toBe('2026-10-31T15:00:00.000Z')
  })

  it('leaves titles alone that have no due date', () => {
    expect(x('Call Bob by phone')).toBeNull()
    expect(x('Review the due diligence memo')).toBeNull()
    expect(x('Pay the amount due')).toBeNull()
    expect(x('Ask Tom about the due date')).toBeNull()
    expect(x('Due by Friday')).toBeNull()
    expect(x('Report due Feb 30')).toBeNull()
  })

  it('falls back to UTC for an unknown zone', () => {
    expect(extractDue('Report due Nov 2 9am', { now, tz: 'Nowhere/Land' })!.dueAt).toBe('2026-11-02T09:00:00.000Z')
  })
})

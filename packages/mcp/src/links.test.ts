import { describe, expect, it } from 'vitest'
import { classify, extractLinks, isActionable, normaliseUrl } from './links'
import { keepAttachment, linksOf } from './adapters'

describe('normaliseUrl', () => {
  it('strips tracking parameters and trailing punctuation', () => {
    expect(normaliseUrl('https://example.com/report?id=7&utm_source=x&utm_medium=email&fbclid=abc&gclid=1&mc_cid=2&mc_eid=3).')).toBe('https://example.com/report?id=7')
    expect(normaliseUrl('https://Example.COM/a/b,')).toBe('https://example.com/a/b')
    expect(normaliseUrl('<https://example.com/x>')).toBe('https://example.com/x')
  })
  it('unwraps Google and Outlook safe links', () => {
    expect(normaliseUrl('https://www.google.com/url?q=https%3A%2F%2Fdocs.google.com%2Fdocument%2Fd%2FABC%2Fedit%3Futm_source%3Dx&sa=D')).toBe('https://docs.google.com/document/d/ABC/edit')
    expect(normaliseUrl('https://nam12.safelinks.protection.outlook.com/?url=https%3A%2F%2Fcontoso.sharepoint.com%2F%3Ab%3A%2Fs%2Fboard%2Fpack.pdf&data=05%7C01')).toBe('https://contoso.sharepoint.com/:b:/s/board/pack.pdf')
  })
  it('rejects mailto, tel and garbage', () => {
    expect(normaliseUrl('mailto:a@b.com')).toBeNull()
    expect(normaliseUrl('tel:+15551234')).toBeNull()
    expect(normaliseUrl('not a url')).toBeNull()
    expect(normaliseUrl('javascript:alert(1)')).toBeNull()
  })
})

describe('classify', () => {
  const cases: [string, ReturnType<typeof classify>][] = [
    ['https://docs.google.com/document/d/1/edit', 'google-doc'],
    ['https://docs.google.com/spreadsheets/d/1/edit', 'google-sheet'],
    ['https://docs.google.com/presentation/d/1/edit', 'google-slides'],
    ['https://docs.google.com/forms/d/1', 'google-drive'],
    ['https://drive.google.com/file/d/1/view', 'google-drive'],
    ['https://www.dropbox.com/s/abc/pack.pdf?dl=0', 'dropbox'],
    ['https://onedrive.live.com/redir?resid=1', 'onedrive'],
    ['https://1drv.ms/b/s!abc', 'onedrive'],
    ['https://contoso.sharepoint.com/sites/board/doc.docx', 'sharepoint'],
    ['https://app.box.com/s/abc', 'box'],
    ['https://na3.docusign.net/Signing/EmailStart.aspx?a=1', 'docusign'],
    ['https://us02web.zoom.us/j/8123456789?pwd=abc', 'zoom'],
    ['https://zoom.us/my/dana', 'zoom'],
    ['https://zoom.us/s/123', 'zoom'],
    ['https://zoom.us/pricing', 'web'],
    ['https://meet.google.com/abc-defg-hij', 'meet'],
    ['https://meet.google.com/', 'web'],
    ['https://teams.microsoft.com/l/meetup-join/19%3ameeting_abc%40thread.v2/0?context=x', 'teams'],
    ['https://teams.live.com/meet/9381234', 'teams'],
    ['https://teams.microsoft.com/l/chat/0/0', 'web'],
    ['https://acme.webex.com/meet/dana', 'webex'],
    ['https://acme.webex.com/acme/j.php?MTID=m1', 'webex'],
    ['https://example.com/whatever', 'web'],
  ]
  it.each(cases)('%s → %s', (url, provider) => expect(classify(url)).toBe(provider))
})

describe('isActionable', () => {
  it.each([
    'https://news.example.com/unsubscribe?u=1',
    'https://example.com/email-preferences',
    'https://example.com/opt-out',
    'https://example.com/account/reset-password?k=1',
    'https://example.com/verify-email?x=1',
    'https://example.com/confirm/abc',
    'https://example.com/activate',
    'https://app.example.com/magic-link?x=1',
    'https://app.example.com/login?next=/x',
    'https://example.com/r?token=abcdef123456',
    'https://example.com/r?otp=123456',
    'https://example.com/r?code=a1b2c3d4',
    'https://na3.docusign.net/Signing/EmailStart.aspx?a=1',
  ])('%s is actionable', (url) => expect(isActionable(url)).toBe(true))
  it.each([
    'https://docs.google.com/document/d/1/edit',
    'https://example.com/reports/q3.pdf',
    'https://example.com/r?code=12',
  ])('%s is not', (url) => expect(isActionable(url)).toBe(false))
})

describe('extractLinks', () => {
  it('reads bare URLs in plain text', () => {
    const links = extractLinks({ text: 'Agenda: https://docs.google.com/document/d/AG/edit. Join https://zoom.us/j/123?pwd=x, or call tel:+1555.' })
    expect(links.map((l) => [l.provider, l.url])).toEqual([
      ['google-doc', 'https://docs.google.com/document/d/AG/edit'],
      ['zoom', 'https://zoom.us/j/123?pwd=x'],
    ])
    expect(links[0]!.label).toBe('docs.google.com / edit')
  })
  it('reads anchors with their text, decodes entities, drops mailto and tracking pixels', () => {
    const html = `<p>Hi <a href="https://example.com/board/pack.pdf?utm_campaign=z&amp;v=2">Board <b>pack</b></a>
      <a href="mailto:dana@example.com">Dana</a>
      <img src="https://t.example.com/open.gif?id=1"> <a href="https://click.mailer.example.com/xyz"></a>
      <a href='https://example.com/unsubscribe?u=9'>Unsubscribe</a></p>`
    const links = extractLinks({ html })
    expect(links).toEqual([
      { url: 'https://example.com/board/pack.pdf?v=2', label: 'Board pack', provider: 'web', actionable: false },
      { url: 'https://example.com/unsubscribe?u=9', label: 'Unsubscribe', provider: 'web', actionable: true },
    ])
  })
  it('drops footer boilerplate but keeps the report link', () => {
    const html = `<a href="https://lookerstudio.google.com/reporting/abc">Google Analytics for His Healing Light</a>
      <a href="https://policies.google.com/privacy">Google Privacy Policy</a>
      <a href="https://lookerstudio.google.com/legal">Data Studio Terms of Service</a>
      <a href="https://example.org/terms">Google Terms of Service</a>
      <a href="https://example.org/view">View this email in your browser</a>
      <a href="https://www.linkedin.com/">LinkedIn</a>`
    expect(extractLinks({ html }).map((l) => l.label)).toEqual(['Google Analytics for His Healing Light'])
  })

  it('drops known open/click beacons', () => {
    expect(extractLinks({ text: 'https://list-manage.com/track/open.php?u=1 https://ct.sendgrid.net/ls/click?x=1' })).toEqual([])
  })
  it('de-duplicates the same URL from html and text, preferring the anchor label', () => {
    const links = extractLinks({ text: 'see https://example.com/q3', html: '<a href="https://example.com/q3">Q3 report</a>' })
    expect(links).toEqual([{ url: 'https://example.com/q3', label: 'Q3 report', provider: 'web', actionable: false }])
  })
  it('unwraps safe links found in html anchors', () => {
    const [l] = extractLinks({ html: '<a href="https://www.google.com/url?q=https://teams.microsoft.com/l/meetup-join/abc&amp;sa=D">Join the meeting</a>' })
    expect(l).toMatchObject({ provider: 'teams', url: 'https://teams.microsoft.com/l/meetup-join/abc', label: 'Join the meeting' })
  })
  it('combines several bodies', () => {
    expect(linksOf([{ text: 'https://a.example.com/x' }, { text: 'https://a.example.com/x https://b.example.com/y' }]).map((l) => l.url)).toEqual(['https://a.example.com/x', 'https://b.example.com/y'])
  })
})

describe('keepAttachment', () => {
  it('skips calendar files and small inline images', () => {
    expect(keepAttachment({ name: 'invite.ics', mimeType: 'text/calendar', size: 3000 })).toBe(false)
    expect(keepAttachment({ name: 'logo.png', mimeType: 'image/png', size: 4000 })).toBe(false)
    expect(keepAttachment({ name: 'photo.jpg', mimeType: 'image/jpeg', size: 400_000 })).toBe(true)
    expect(keepAttachment({ name: 'Board pack.pdf', mimeType: 'application/pdf', size: 12 })).toBe(true)
    expect(keepAttachment({ name: '  ', mimeType: 'application/pdf', size: 12 })).toBe(false)
  })
})

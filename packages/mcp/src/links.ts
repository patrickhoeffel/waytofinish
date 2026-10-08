/**
 * Links found in message bodies: extracted from plain text and HTML, normalised, unwrapped from
 * safe-link redirects, classified by provider, and flagged when opening them would *do* something
 * (sign, unsubscribe, sign in). Tracking beacons and mailto:/tel: are dropped.
 */
export type LinkProvider =
  | 'google-doc' | 'google-sheet' | 'google-slides' | 'google-drive'
  | 'dropbox' | 'onedrive' | 'sharepoint' | 'box' | 'docusign'
  | 'zoom' | 'meet' | 'teams' | 'webex' | 'web'

export type FoundLink = { url: string; label: string; provider: LinkProvider; actionable: boolean }

const TRACKING_PARAMS = /^(utm_\w+|fbclid|gclid|dclid|msclkid|mc_cid|mc_eid|_hsenc|_hsmi|mkt_tok|yclid|igshid|ref_src)$/i

/** Undo a single safe-link / redirect wrapper (Google, Outlook ATP, common click trackers with ?url=). */
function unwrap(u: URL): URL {
  const host = u.hostname.toLowerCase()
  const inner =
    (host === 'www.google.com' || host === 'google.com') && u.pathname === '/url' ? (u.searchParams.get('q') ?? u.searchParams.get('url'))
      : host.endsWith('safelinks.protection.outlook.com') ? u.searchParams.get('url')
        : null
  if (!inner) return u
  try { return new URL(inner) } catch { return u }
}

export function normaliseUrl(raw: string): string | null {
  const trimmed = raw.trim().replace(/^<|>$/g, '').replace(/[)\].,;:!?'"]+$/, '')
  let u: URL
  try { u = new URL(trimmed) } catch { return null }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null
  u = unwrap(u)
  for (const k of [...u.searchParams.keys()]) if (TRACKING_PARAMS.test(k)) u.searchParams.delete(k)
  u.hash = u.hash === '#' ? '' : u.hash
  u.hostname = u.hostname.toLowerCase()
  let s = u.toString()
  if (s.endsWith('?')) s = s.slice(0, -1)
  return s
}

export function classify(url: string): LinkProvider {
  let u: URL
  try { u = new URL(url) } catch { return 'web' }
  const h = u.hostname.toLowerCase(), p = u.pathname
  if (h === 'docs.google.com') {
    if (p.startsWith('/document')) return 'google-doc'
    if (p.startsWith('/spreadsheets')) return 'google-sheet'
    if (p.startsWith('/presentation')) return 'google-slides'
    return 'google-drive'
  }
  if (h === 'drive.google.com') return 'google-drive'
  if (h === 'meet.google.com' && /^\/[a-z]{3}-[a-z]{4}-[a-z]{3}/i.test(p)) return 'meet'
  if (/(^|\.)zoom\.us$/.test(h) && /^\/(j|my|s|w)\//.test(p)) return 'zoom'
  if ((h === 'teams.microsoft.com' && p.startsWith('/l/meetup-join')) || (h === 'teams.live.com' && p.startsWith('/meet'))) return 'teams'
  if (/(^|\.)webex\.com$/.test(h) && /\/(meet|join|j\.php)/i.test(p)) return 'webex'
  if (/(^|\.)dropbox\.com$/.test(h) || h === 'db.tt') return 'dropbox'
  if (h === 'onedrive.live.com' || h === '1drv.ms') return 'onedrive'
  if (h.endsWith('.sharepoint.com')) return 'sharepoint'
  if (/(^|\.)box\.com$/.test(h)) return 'box'
  if (/(^|\.)docusign\.(net|com)$/.test(h)) return 'docusign'
  return 'web'
}

export const isJoinProvider = (p: LinkProvider): p is 'zoom' | 'meet' | 'teams' | 'webex' => p === 'zoom' || p === 'meet' || p === 'teams' || p === 'webex'

const ACTION_PATH = /(unsubscribe|opt-?out|optout|email-?preferences|manage-?preferences|subscription-?center|reset-?password|password-?reset|forgot|verify|verification|confirm|activate|magic|one-?click|login|log-?in|sign-?in|signin|auth|sso|accept-?invite|decline|rsvp)/i
const ACTION_QUERY = /^(token|otp|code|auth|key|sig|signature|hash|t|oobcode|ticket|nonce)$/i

/** Opening it would act: sign, unsubscribe, sign you in, confirm something, or carry a one-time token. */
export function isActionable(url: string, provider = classify(url)): boolean {
  if (provider === 'docusign') return true
  let u: URL
  try { u = new URL(url) } catch { return false }
  if (ACTION_PATH.test(u.pathname) || ACTION_PATH.test(u.hostname.split('.')[0] ?? '')) return true
  for (const [k, v] of u.searchParams) if (ACTION_QUERY.test(k) && v.length >= 6) return true
  return false
}

/** Beacons, pixels and bare click-redirect hosts: never worth listing. */
function isTracking(u: URL, label: string): boolean {
  const h = u.hostname
  if (/\.(gif|png)$/i.test(u.pathname) && /(open|track|pixel|beacon|o\.gif|spacer)/i.test(u.pathname)) return true
  if (/^(click|track|t|links?|email|e|r|go|trk|l)\./.test(h) && !label) return true
  if (/(list-manage\.com\/track|mailchimp\.com\/track|sendgrid\.net\/wf\/open|mandrillapp\.com\/track|hubspotlinks|mjt\.lu|ct\.sendgrid\.net)/i.test(u.toString())) return true
  return false
}

/**
 * Footer boilerplate every newsletter and notice carries: legal pages, preference centres, "view in
 * browser", app stores and social profiles. Not material anyone needs to read for a meeting.
 */
const BOILERPLATE_LABEL = /^(privacy( policy| notice| statement)?|(google |data studio |[\w.]+ )?(terms( of (service|use))?|privacy policy)|cookie (policy|settings)|legal|help( cent(er|re))?|support|contact us|about us|view (this )?(email |message )?(in|on) (your )?(a )?(web )?browser|view online|web version|manage (your )?(email )?(preferences|subscriptions?|notifications)|(email |notification )?(preferences|settings)|update (your )?preferences|download (on|from) the app store|get it on google play|app store|google play|facebook|twitter|x|linkedin|instagram|youtube|tiktok|follow us( on \w+)?|forward to a friend)$/i
const BOILERPLATE_URL = /^https:\/\/(policies\.google\.com|www\.google\.com\/(intl\/[^/]+\/)?policies|support\.google\.com|(www\.)?(facebook|twitter|x|linkedin|instagram|youtube|tiktok)\.com\/?$|apps\.apple\.com|play\.google\.com\/store)|\/(privacy|privacy-policy|terms|terms-of-service|tos|legal|cookie-policy)\/?$/i
export const isBoilerplate = (url: string, label: string) => BOILERPLATE_LABEL.test(label.trim()) || BOILERPLATE_URL.test(url)

const decode = (s: string) => s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ')

function readableLabel(url: string, anchor: string | null): string {
  const a = anchor?.replace(/\s+/g, ' ').trim()
  if (a && a.length >= 2 && !/^https?:\/\//i.test(a) && a.length <= 120) return a
  try {
    const u = new URL(url)
    const tail = u.pathname.split('/').filter(Boolean).slice(-1)[0]
    return tail ? `${u.hostname.replace(/^www\./, '')} / ${decodeURIComponent(tail).slice(0, 60)}` : u.hostname.replace(/^www\./, '')
  } catch { return url.slice(0, 80) }
}

/** All links in a message body (plain text and/or HTML), de-duplicated by normalised URL. */
export function extractLinks(o: { text?: string | null; html?: string | null }): FoundLink[] {
  const found = new Map<string, FoundLink>()
  const add = (raw: string, anchor: string | null) => {
    const url = normaliseUrl(decode(raw))
    if (!url) return
    const u = new URL(url)
    const label = readableLabel(url, anchor ? decode(anchor.replace(/<[^>]+>/g, '')) : null)
    if (isTracking(u, anchor ?? '') || isBoilerplate(url, label)) return
    if (found.has(url)) {
      // Prefer an anchor-text label over a derived one
      if (anchor && !/^https?:/i.test(anchor)) found.set(url, { ...found.get(url)!, label })
      return
    }
    const provider = classify(url)
    found.set(url, { url, label, provider, actionable: isActionable(url, provider) })
  }
  if (o.html) {
    for (const m of o.html.matchAll(/<a\b[^>]*?href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)) add(m[1]!, m[2] ?? null)
  }
  const plain = o.text ?? (o.html ? o.html.replace(/<[^>]+>/g, ' ') : '')
  for (const m of plain.matchAll(/\bhttps?:\/\/[^\s<>"'`]+/gi)) add(m[0], null)
  return [...found.values()]
}

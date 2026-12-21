import { test, type Page } from '@playwright/test'
import path from 'node:path'

/**
 * The README's screenshots, of a made-up week: real tasks and projects created through the API,
 * plus mail threads, chat and meetings served from here (local mode has no Gmail or Calendar).
 * The browser's clock is pinned to the coming Tuesday at 10:15 AM, and every date is relative to it.
 */
const OUT = path.resolve(__dirname, '../../docs/images')
const shot = (name: string) => path.join(OUT, `${name}.png`)

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const NOW = (() => { const d = new Date(); d.setDate(d.getDate() + ((2 - d.getDay() + 7) % 7 || 7)); d.setHours(10, 15, 0, 0); return d })()
const at = (days: number, hour: number, minute = 0) => { const d = new Date(NOW); d.setDate(d.getDate() + days); d.setHours(hour, minute, 0, 0); return d.toISOString() }
const ago = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000).toISOString()
const dayStart = (iso: string) => { const d = new Date(iso); d.setHours(0, 0, 0, 0); return d.getTime() }
/** The list's groups as of NOW (the server groups by the real clock) */
function groupOf(due: string | null): string {
  if (!due) return 'later'
  const days = Math.round((dayStart(due) - dayStart(NOW.toISOString())) / 86_400_000)
  if (days <= 0) return 'today'
  if (days === 1) return 'tomorrow'
  return days < 7 - NOW.getDay() ? 'week' : 'upcoming'
}
const when = (iso: string) => new Date(iso).toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' })

const ME = 'jordan@northwind.example'
const gmail = { slug: 'gmail', label: ME }
const chat = { slug: 'google-chat', label: ME }

const MAIL = [
  { n: 1, title: 'Board deck timing', from: 'Dana Ruiz <dana@northwind.example>', snippet: 'Could you send the Q4 deck by Friday so I can circulate it before the meeting?', hours: 50 },
  { n: 2, title: 'Weekly metrics', from: 'Finance <finance@northwind.example>', snippet: 'Revenue up 6% week over week; churn flat. Full dashboard attached.', hours: 5 },
  { n: 3, title: 'Signed SOW?', from: 'Marcus Lee <marcus@contoso.example>', snippet: 'Following up on the statement of work for the January engagement.', hours: 30 },
  { n: 4, title: 'Offsite venue options', from: 'Priya Shah <priya@northwind.example>', snippet: 'Three venues in Denver shortlisted, all with space for 40.', hours: 20 },
]
const CHAT = [
  { n: 11, title: '#platform-hiring', from: 'Ava Chen', snippet: 'Two strong backend candidates for Thursday loops.', hours: 3 },
  { n: 12, title: '#launch', from: 'Sam Okafor', snippet: 'Release notes draft is in the doc. Comments welcome by EOD.', hours: 1 },
]
const message = (m: { n: number; title: string; from: string; snippet: string; hours: number }, system: { slug: string; label: string }) =>
  ({ id: id(m.n), title: m.title, from: m.from, snippet: m.snippet, observedAt: ago(m.hours), url: null, system, taskIds: [] })

const EVENTS = [
  { title: 'Platform standup', d: 0, h: 9, m: 0, len: 30, people: 8 },
  { title: '1:1 with Ava', d: 0, h: 11, m: 30, len: 30, people: 2 },
  { title: 'Board prep', d: 0, h: 14, m: 0, len: 60, people: 4 },
  { title: 'Contoso check-in', d: 0, h: 16, m: 0, len: 45, people: 5 },
  { title: 'Platform standup', d: 1, h: 9, m: 0, len: 30, people: 8 },
  { title: 'Hiring loop: backend', d: 1, h: 13, m: 0, len: 90, people: 4 },
  { title: 'Platform standup', d: 2, h: 9, m: 0, len: 30, people: 8 },
  { title: 'Q4 board meeting', d: 3, h: 10, m: 0, len: 120, people: 9 },
  { title: 'Launch review', d: 6, h: 15, m: 0, len: 60, people: 6 },
  { title: 'Denver offsite planning', d: 9, h: 11, m: 0, len: 60, people: 5 },
  { title: 'Quarterly planning', d: 14, h: 10, m: 0, len: 180, people: 12 },
]

async function seed(page: Page) {
  const post = async (url: string, data: unknown) => (await (await page.request.post(url, { data })).json()) as { id: string }
  const patch = (url: string, data: unknown) => page.request.patch(url, { data })
  const board = await post('/api/projects', { name: 'Board & investors' })
  const hiring = await post('/api/projects', { name: 'Platform hiring' })
  const offsite = await post('/api/projects', { name: 'Denver offsite' })
  const tasks: { title: string; summary?: string; dueAt?: string; priority: number; projectId?: string }[] = [
    { title: 'Send the Q4 board deck to Dana', summary: 'Dana needs it by Friday to circulate before the board meeting. Include the revised hiring plan and the January forecast.', dueAt: at(1, 17), priority: 1, projectId: board.id },
    { title: 'Review Ava’s pricing proposal', dueAt: at(0, 15), priority: 2 },
    { title: 'Draft the hiring plan for the platform team', dueAt: at(2, 12), priority: 1, projectId: hiring.id },
    { title: 'Book flights for the Denver offsite', priority: 0, projectId: offsite.id },
    { title: 'Renew passport', dueAt: at(10, 17), priority: 0 },
    { title: 'Write the January investor update', dueAt: at(12, 17), priority: 0, projectId: board.id },
    { title: 'Share interview rubric with the panel', dueAt: at(0, 12), priority: 0, projectId: hiring.id },
  ]
  for (const t of tasks) {
    const { projectId, ...create } = t
    const made = await post('/api/commitments', create)
    if (projectId) await patch(`/api/commitments/${made.id}`, { projectId })
  }
}

/** Mail, chat and meetings, as if Google were connected */
async function serveConnected(page: Page) {
  await page.route(/\/api\/calendar\/events\?/, (route) => route.fulfill({
    json: { connected: 1, errors: [], events: EVENTS.map((e, i) => {
      const start = at(e.d, e.h, e.m)
      return { id: `evt-${i}`, title: e.title, start, end: new Date(new Date(start).getTime() + e.len * 60_000).toISOString(), allDay: false, location: null, url: null,
        meetUrl: null, attendees: e.people, response: 'accepted', calendar: { id: 'primary', name: 'Work', account: ME, color: null, owned: true } }
    }) },
  }))
  await page.route(/\/api\/workspace\/sources\?/, (route) => route.fulfill({ json: [
    { key: 'gmail', label: 'Gmail', sublabel: null, slug: 'gmail', account: ME, parent: null, messages: MAIL.map((m) => message(m, gmail)), taskIds: [] },
    { key: 'chat', label: 'Google Chat', sublabel: null, slug: 'google-chat', account: ME, parent: null, messages: CHAT.map((m) => message(m, chat)), taskIds: [] },
    { key: 'calendar', label: 'Google Calendar', sublabel: null, slug: 'google-calendar', account: ME, parent: null, messages: [], taskIds: [] },
  ] }))
  // The real list (the seeded tasks) plus the threads and meetings a connected inbox would add
  await page.route(/\/api\/todo\?/, async (route) => {
    type Item = { group: string; due: string | null; why: string[]; [k: string]: unknown }
    const real = await (await route.fetch()).json() as { groups: { key: string; items: Item[] }[]; finished: unknown }
    const row = (group: string, key: string, verb: string, title: string, why: string[], refs: Record<string, string>, extra: Record<string, unknown> = {}): Item =>
      ({ id: key, verb, title, group, why, sourceId: 'mail:work', groupKey: `acct:${ME}`, at: ago(2), due: null, importance: 0.8, urgency: 0.6, size: 'quick', refs, ...extra })
    const items: Item[] = [
      row('now', 'meeting:evt-1', 'attend', 'Attend: 1:1 with Ava', ['At 11:30 AM', '2 people'], { meetingId: 'evt-1' }, { sourceId: 'calendar:work', size: null, at: at(0, 11, 30) }),
      row('today', `thread:${id(1)}`, 'reply', 'Reply to Dana Ruiz: board deck timing', ['Dana is waiting 2 days', 'Board member'], { messageId: id(1) }),
      row('today', `thread:${id(2)}`, 'read', 'Read: Weekly metrics from Finance', ['Important sender'], { messageId: id(2) }),
      row('today', `thread:${id(4)}`, 'reply', 'Reply to Priya: offsite venue options', ['Asked you a question'], { messageId: id(4) }),
      row('waiting', `thread:${id(3)}`, 'nudge', 'Nudge Marcus: signed SOW', ['Waiting 1 day'], { messageId: id(3) }),
      ...real.groups.flatMap((g) => g.items).map((i) => ({ ...i, group: groupOf(i.due), why: i.due ? [`Due ${when(i.due)}`] : [] })),
    ]
    const order = ['now', 'today', 'tomorrow', 'week', 'upcoming', 'later', 'waiting']
    const groups = order.map((key) => ({ key, items: items.filter((i) => i.group === key) })).filter((g) => g.items.length)
    await route.fulfill({ json: { ...real, groups, finished: { inboxFinished: false, readLeft: 1, replyLeft: 2, clearedToday: 6, medianWaitTodayMinutes: 95 } } })
  })
}

/** Settings › AI with a Claude key of the user's own in use */
async function serveAiSettings(page: Page) {
  await page.route(/\/api\/ai$/, async (route) => {
    if (route.request().method() !== 'GET') return route.continue()
    const real = await (await route.fetch()).json() as { providers: { id: string }[] }
    const models = { fast: 'claude-haiku-5-5', standard: 'claude-sonnet-5-5', best: 'claude-opus-5-5' }
    await route.fulfill({ json: { ...real, active: 'anthropic', app: { available: true, todayUsd: 0, limitUsd: 1 }, own: { todayUsd: 0.42, d30Usd: 6.18, limitUsd: 5 },
      providers: real.providers.map((p) => p.id === 'anthropic' ? { ...p, key: { last4: '7Q2x', models, checkedAt: ago(1), lastError: null } } : p) } })
  })
}

/** One chat turn, streamed the way the API streams it */
async function serveChat(page: Page) {
  const sse = (events: object[]) => events.map((e) => `event: ${(e as { type: string }).type}\ndata: ${JSON.stringify(e)}\n\n`).join('')
  await page.route(/\/api\/chat\/threads\/[0-9a-f-]+\/messages$/, async (route) => {
    if (route.request().method() !== 'POST') return route.continue()
    await route.fulfill({ status: 200, headers: { 'content-type': 'text/event-stream' }, body: sse([
      { type: 'start', userMessageId: id(21), blocked: false },
      { type: 'text', text: 'Here’s how today looks. You have **four meetings** and two tasks due, so the open blocks are short:\n\n' },
      { type: 'text', text: '1. **Before your 11:30 with Ava:** review her pricing proposal (due 3 PM). It’s the one she’ll ask about.\n' },
      { type: 'text', text: '2. **Reply to Dana** about the board deck. She’s waited two days; tell her Wednesday 5 PM.\n' },
      { type: 'text', text: '3. **12:30–2:00 is clear:** draft the platform hiring plan there, then share the rubric with the panel.\n\n' },
      { type: 'text', text: 'Marcus still hasn’t returned the signed SOW. Want me to draft a nudge?' },
      { type: 'memory', memory: { id: id(22), content: 'Prefers deep work after lunch' } },
      { type: 'done', messageId: id(23), title: 'Plan my day' },
    ]) })
  })
}

async function theme(page: Page, value: 'muted' | 'dark') {
  await page.goto('/settings#preferences')
  await page.getByLabel('Theme').selectOption(value)
}

test('README screenshots', async ({ page }) => {
  test.setTimeout(120_000)
  await page.clock.setFixedTime(NOW)
  await seed(page)
  await serveConnected(page)
  await theme(page, 'muted')

  // Home: sources, the to-do list, and the Workspace on the selected task
  await page.goto('/')
  await page.locator('.todo-row', { hasText: 'Send the Q4 board deck' }).locator('.todo-main').click()
  await page.locator('.card.target').waitFor()
  await page.waitForTimeout(500)
  await page.screenshot({ path: shot('home') })

  // The month view beside the date
  await page.getByTestId('month-view').click()
  await page.getByRole('dialog', { name: 'Month view' }).locator('.month-day.today').hover()
  await page.waitForTimeout(300)
  await page.screenshot({ path: shot('month'), clip: { x: 0, y: 40, width: 760, height: 520 } })
  await page.keyboard.press('Escape')

  // Chat in the Workspace column
  await serveChat(page)
  await page.getByRole('radiogroup', { name: 'Workspace view' }).getByRole('radio', { name: 'Chat' }).click()
  const box = page.getByLabel('Message the assistant')
  await box.fill('What should I focus on today?')
  await box.press('Enter')
  await page.locator('.chat-msg.assistant .chat-chip').waitFor()
  await page.waitForTimeout(300)
  await page.screenshot({ path: shot('chat') })

  // Settings › AI: bring your own key
  await serveAiSettings(page)
  await page.goto('/settings#ai')
  await page.locator('#ai').waitFor()
  await page.waitForTimeout(300)
  const ai = (await page.locator('#ai').boundingBox())!
  await page.screenshot({ path: shot('settings-ai'), clip: { x: ai.x - 24, y: ai.y - 8, width: ai.width + 48, height: ai.height + 20 } })

  // Dark theme
  await theme(page, 'dark')
  await page.goto('/')
  await page.getByRole('radiogroup', { name: 'Workspace view' }).getByRole('radio', { name: 'Task' }).click()
  await page.locator('.todo-row', { hasText: 'Draft the hiring plan' }).locator('.todo-main').click()
  await page.locator('.card.target').waitFor()
  await page.waitForTimeout(500)
  await page.screenshot({ path: shot('home-dark') })
})

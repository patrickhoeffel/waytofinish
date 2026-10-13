import { expect, test, type Page } from '@playwright/test'

// A fixed view, so the ring, lanes and colours are deterministic
const now = Date.now()
const iso = (h: number) => new Date(now + h * 3_600_000).toISOString()
const q = (id: string, label: string, kind: string, groupKey: string, volume7d: number, signal7d: number) =>
  ({ id, label, kind, groupKey, volume7d, signal7d, lastAt: iso(-1), lastCheckedAt: kind === 'person' ? null : iso(-0.2) })
const system = {
  groups: [{ key: 'acct:pat@work.test', label: 'pat@work.test' }, { key: 'acct:pat@home.test', label: 'pat@home.test' }, { key: 'acct:you', label: 'You' }],
  queues: [
    q('mail:w', 'Mail', 'mail', 'acct:pat@work.test', 40, 9), q('cal:w', 'Calendar', 'calendar', 'acct:pat@work.test', 12, 4),
    q('chat:w:s1', 'Team space', 'chat', 'acct:pat@work.test', 25, 3), q('mail:h', 'Mail', 'mail', 'acct:pat@home.test', 18, 2),
    q('manual', 'Typed by you', 'manual', 'acct:you', 3, 3),
  ],
}
const person = { groups: [{ key: 'dom:work.test', label: 'work.test' }], queues: [q('person:dana', 'Dana Ruiz', 'person', 'dom:work.test', 8, 3)] }
const empty = { groups: [], queues: [] }
const item = (id: string, title: string, lane: string, sys: string, reasons: string[], extra: Record<string, unknown> = {}) => ({
  id, type: 'message', title, from: 'Dana Ruiz', at: iso(-2), due: null, lane, importance: 0.8, urgency: lane === 'now' ? 0.9 : 0.4, reasons,
  queues: { system: sys, person: 'person:dana', project: null, tag: null }, refs: { messageId: '00000000-0000-4000-8000-0000000000aa' }, ...extra,
})
const VIEW = {
  generatedAt: iso(0),
  sources: system.queues,
  rings: { system, person, project: empty, tag: empty },
  items: [
    item('m:1', 'Can you send the Q3 deck?', 'now', 'mail:w', ['Important sender', 'Waiting 2 days']),
    item('m:2', 'Lunch Thursday?', 'reply', 'mail:h', ['Waiting 4h']),
    item('t:1', 'Book flights to Chicago', 'do', 'manual', ['Due in 30h'], { type: 'task', importance: 0.6, urgency: 0.55, refs: { taskId: '00000000-0000-4000-8000-0000000000bb' } }),
    item('m:3', 'Board pack for Thursday', 'read', 'chat:w:s1', ['Important']),
    item('m:4', 'Weekly digest', 'glance', 'mail:w', ['Automated'], { importance: 0.25, urgency: 0.15 }),
    item('m:5', 'Your receipt from Porkbun', 'skip', 'mail:w', ['Automated']),
  ],
}

async function open(page: Page, width = 1440) {
  await page.setViewportSize({ width, height: 900 })
  await page.route(/\/api\/focus$/, (r) => r.fulfill({ json: VIEW }))
  await page.addInitScript(() => { localStorage.removeItem('weftotum.focus.squelch'); localStorage.setItem('weftotum.focus.grouping', '"system"') })
  await page.goto('/focus')
}

test('Focus: the ring of sources, five lanes, a legend, and items coloured by their source group', async ({ page }) => {
  await open(page)
  await expect(page.getByRole('link', { name: 'Focus', exact: true })).toHaveAttribute('aria-current', 'page')
  await expect(page.locator('.focus-dot')).toHaveCount(5)
  for (const [lane, n] of [['Now', 1], ['Reply', 1], ['Do', 1], ['Read', 1], ['Glance', 1]] as const) {
    await expect(page.locator('.focus-lane-head', { hasText: lane })).toContainText(String(n))
  }
  // Skipped items stay out of the lanes
  await expect(page.locator('.focus-item', { hasText: 'Your receipt' })).toHaveCount(0)
  await expect(page.getByRole('list', { name: 'Group colours' })).toContainText('pat@work.test')
  // The item's rule is the colour of the group its source sits in (work mail and the work space share it)
  const rule = (title: string) => page.locator('.focus-item', { hasText: title }).evaluate((el) => getComputedStyle(el).borderLeftColor)
  const dot = (label: string) => page.getByRole('button', { name: new RegExp(`^${label}:`) }).locator('.dot').evaluate((el) => getComputedStyle(el).fill)
  expect(await rule('Can you send the Q3 deck?')).toBe(await rule('Board pack for Thursday'))
  expect(await rule('Can you send the Q3 deck?')).not.toBe(await rule('Lunch Thursday?'))
  expect(await rule('Book flights to Chicago')).toBe(await dot('Typed by you'))
})

test('Focus: hovering an item draws a line to its source; clicking a source zooms into it', async ({ page }) => {
  await open(page)
  await expect(page.locator('.focus-links path')).toHaveCount(0)
  await page.locator('.focus-item', { hasText: 'Lunch Thursday?' }).hover()
  await expect(page.locator('.focus-links path')).toHaveCount(1)
  await page.mouse.move(5, 5)
  await expect(page.locator('.focus-links path')).toHaveCount(0)

  await page.getByRole('button', { name: /^Mail: 40 this week/ }).click()
  const zoom = page.getByRole('complementary', { name: 'Everything from Mail' })
  await expect(zoom).toContainText('Can you send the Q3 deck?')
  await expect(zoom.locator('li.filtered')).toContainText('Your receipt from Porkbun')
  await expect(zoom.locator('li.filtered')).toContainText('Automated')
  await page.keyboard.press('Escape')
  await expect(zoom).toHaveCount(0)
})

test('Focus: a lane opens full size; arrows switch lanes and Esc closes', async ({ page }) => {
  await open(page)
  await page.locator('#lane-reply').click()
  const overlay = page.getByRole('dialog', { name: 'Focus: Reply' })
  await expect(overlay).toBeVisible()
  await expect(overlay.locator('.focus-row')).toContainText('Lunch Thursday?')
  await expect(overlay.locator('.focus-row .origin')).toContainText('pat@home.test')
  await page.keyboard.press('ArrowRight')
  await expect(page.getByRole('dialog', { name: 'Focus: Do' })).toBeVisible()
  await page.getByRole('button', { name: 'Previous lane: Reply' }).click()
  await page.getByRole('button', { name: 'Previous lane: Now' }).click()
  await expect(page.getByRole('dialog', { name: 'Focus: Now' })).toContainText('Can you send the Q3 deck?')
  await expect(page.getByRole('button', { name: 'No previous lane' })).toBeDisabled()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

test('Focus: the squelch dials filter lanes without losing items', async ({ page }) => {
  await open(page)
  await page.getByLabel('Urgency squelch').fill('0.5')
  await expect(page.locator('.focus-item', { hasText: 'Lunch Thursday?' })).toHaveCount(0)
  await expect(page.locator('.lane-reply')).toContainText('1 under the squelch')
  await expect(page.locator('.focus-item', { hasText: 'Can you send the Q3 deck?' })).toHaveCount(1)
  await page.getByLabel('Urgency squelch').fill('0')
  await expect(page.locator('.focus-item', { hasText: 'Lunch Thursday?' })).toHaveCount(1)
})

test('Focus on a phone: no ring, the lanes as columns, and the overlay still opens', async ({ page }) => {
  await open(page, 390)
  await expect(page.locator('.focus-ring')).toHaveCount(0)
  await expect(page.locator('.focus-lane')).toHaveCount(5)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  await page.locator('.focus-item', { hasText: 'Lunch Thursday?' }).click()
  await expect(page.getByRole('dialog', { name: 'Focus: Reply' })).toBeVisible()
})

test('Color strength is a preference: Vivid sets the page attribute and stronger group colours', async ({ page }) => {
  await page.goto('/settings#preferences')
  const display = page.getByRole('group', { name: 'Display' })
  const strength = display.getByRole('radiogroup', { name: 'Color strength' })
  const token = () => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--group-0').trim())
  await expect(page.locator('html')).not.toHaveAttribute('data-color-strength', /.+/)
  const subtle = await token()
  try {
    await strength.getByRole('radio', { name: 'Vivid' }).click()
    await expect(page.locator('html')).toHaveAttribute('data-color-strength', 'vivid')
    expect(await token()).not.toBe(subtle)
    // It follows the account, not just this page
    await page.reload()
    await expect(page.locator('html')).toHaveAttribute('data-color-strength', 'vivid')
  } finally {
    await page.request.patch('/api/me/preferences', { data: { colorStrength: 'subtle' } })
  }
})

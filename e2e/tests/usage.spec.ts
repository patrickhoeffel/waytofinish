import { expect, test } from '@playwright/test'

const admin = () => process.env.E2E_ADMIN_URL ?? 'http://localhost:5185'

test('Settings › Account shows your AI usage today against your allowance', async ({ page }) => {
  await page.goto('/settings#account')
  // The local user is a superuser, who has no limit unless one is set
  await expect(page.getByTestId('ai-usage')).toHaveText(/^\$\d+\.\d{2} \(no limit\)$|^<\$0\.01 \(no limit\)$/)
  // A tester with a limit sees spend of allowance
  await page.route('**/api/me/usage', (r) => r.fulfill({ json: { todayUsd: 0.12, limitUsd: 1, resetsAt: '2026-10-12T00:00:00.000Z' } }))
  await page.reload()
  await expect(page.getByTestId('ai-usage')).toHaveText('$0.12 of $1.00 (resets at midnight UTC)')
  await page.route('**/api/me/usage', (r) => r.fulfill({ json: { todayUsd: 1.02, limitUsd: 1, resetsAt: '2026-10-12T00:00:00.000Z' } }))
  await page.reload()
  await expect(page.getByTestId('ai-usage')).toContainText("Today's allowance is used up.")
})

test('Admin › Usage: totals, a daily chart, per-user rows with breakdowns, and inline limits', async ({ page }) => {
  const day = (i: number) => new Date(Date.UTC(2026, 8, 12 + i)).toISOString().slice(0, 10)
  const days = Array.from({ length: 30 }, (_, i) => ({ date: day(i), usd: i === 29 ? 0.48 : i % 5 === 0 ? 0.2 : 0, calls: i === 29 ? 6 : i % 5 === 0 ? 2 : 0 }))
  const view = {
    days: 30,
    totals: { todayUsd: 0.48, d7Usd: 1.48, d30Usd: 3.48, calls: 18 },
    daily: days,
    unattributedUsd: 0.01,
    defaults: { userUsd: 1, superuserUsd: null, totalUsd: 20 },
    users: [
      { id: '00000000-0000-4000-8000-000000000001', label: 's•••@example.com', role: 'user', todayUsd: 0.42, d7Usd: 1.42, d30Usd: 3.42, calls: 12, limitUsd: 1, limitOverrideUsd: null,
        byAgent: [{ name: 'prep', usd: 2, calls: 1 }, { name: 'chat', usd: 1.3, calls: 2 }, { name: 'extraction', usd: 0.12, calls: 9 }],
        byModel: [{ name: 'claude-sonnet-5-5', usd: 2, calls: 1 }, { name: 'claude-opus-5-5', usd: 1.3, calls: 2 }, { name: 'claude-haiku-5-5', usd: 0.12, calls: 9 }],
        byProvider: [{ name: 'anthropic', usd: 3.42, calls: 12 }], ownKeyD30Usd: 0.75 },
      { id: '00000000-0000-4000-8000-000000000002', label: 'local user', role: 'superuser', todayUsd: 0.05, d7Usd: 0.05, d30Usd: 0.05, calls: 1, limitUsd: null, limitOverrideUsd: null, byAgent: [], byModel: [], byProvider: [], ownKeyD30Usd: 0 },
    ],
  }
  const patches: unknown[] = []
  await page.route('**/api/admin/usage*', (r) => r.fulfill({ json: view }))
  await page.route('**/api/admin/users/*', async (r) => {
    if (r.request().method() !== 'PATCH') return r.continue()
    patches.push(r.request().postDataJSON())
    await r.fulfill({ json: { ok: true } })
  })
  await page.goto(`${admin()}/usage`)
  await expect(page.getByRole('heading', { name: 'AI usage' })).toBeVisible()
  await expect(page.locator('.usage-stat', { hasText: 'Today' })).toContainText('$0.48')
  await expect(page.locator('.usage-stat', { hasText: 'Last 30 days' })).toContainText('$3.48')
  await expect(page.getByText('$20.00 for everyone together')).toBeVisible()
  await expect(page.getByRole('img', { name: /Daily AI spend, last 30 days, highest \$0\.48/ })).toBeVisible()
  await expect(page.locator('rect.usage-bar')).toHaveCount(30)

  const sam = page.getByRole('row', { name: /s•••@example\.com/ })
  await expect(sam).toContainText('$0.42')
  await expect(sam).toContainText('$3.42')
  await sam.getByRole('button', { name: /s•••@example\.com/ }).click()
  await expect(page.getByText('claude-sonnet-5-5')).toBeVisible()
  await expect(page.locator('.usage-breakdown').first()).toContainText('prep')
  await expect(page.getByText('Also $0.75 in the last 30 days on their own AI key')).toBeVisible()

  // Inline limit: a value overrides, blank restores the default
  const limit = page.getByLabel('Daily AI limit for s•••@example.com')
  await limit.fill('2.5')
  await limit.press('Enter')
  await expect.poll(() => patches.length).toBe(1)
  expect(patches[0]).toEqual({ aiDailyLimitUsd: 2.5 })
  await expect(page.getByRole('row', { name: /local user/ })).toContainText('no limit')
})

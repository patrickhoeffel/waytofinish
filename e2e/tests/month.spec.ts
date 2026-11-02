import { expect, test } from '@playwright/test'

test('month view beside the date: see the month, move by keyboard, and pick a day', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')
  const strip = page.getByRole('region', { name: 'Calendar' })
  const open = strip.getByTestId('month-view')
  await open.click()
  const pop = page.getByRole('dialog', { name: 'Month view' })
  await expect(pop).toBeVisible()
  await expect(pop.locator('.month-day')).toHaveCount(42)
  // Sunday-first, as US calendars are
  await expect(pop.locator('.month-dow').first()).toHaveText('Su')
  expect(await pop.locator('.month-day').first().getAttribute('aria-label')).toMatch(/^Sunday/)
  await expect(pop.locator('.month-day.today')).toHaveCount(1)
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT, clip: { x: 0, y: 40, width: 640, height: 460 } })

  // Today has focus; the right arrow moves to tomorrow, Enter picks it, and the strip follows
  await expect(pop.locator('.month-day.today')).toBeFocused()
  const tomorrow = await pop.locator('.month-day.today').evaluate((el) => {
    const all = [...el.parentElement!.querySelectorAll('.month-day')]
    return (all[all.indexOf(el) + 1] as HTMLElement).getAttribute('aria-label')!.split(',')[0]!
  })
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('Enter')
  await expect(pop).toBeHidden()
  const [weekday, rest] = tomorrow.split(' ')
  await expect(strip.locator('.cal-head strong').first()).toContainText(weekday!)
  void rest

  // Next month, then Escape closes and focus returns to the button
  await open.click()
  const month = await pop.locator('.month-head strong').textContent()
  await pop.getByRole('button', { name: 'Next month' }).click()
  await expect(pop.locator('.month-head strong')).not.toHaveText(month!)
  await page.keyboard.press('Escape')
  await expect(pop).toBeHidden()
  await expect(open).toBeFocused()
})

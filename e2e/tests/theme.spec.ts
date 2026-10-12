import { expect, test } from '@playwright/test'

test('theme picker (Settings › Preferences › Display) switches themes and remembers the choice', async ({ page }) => {
  await page.goto('/settings#preferences')
  const bg = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor)

  await page.getByLabel('Theme').selectOption('muted')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'muted')
  expect(await bg()).toBe('rgb(247, 245, 240)')

  await page.getByLabel('Theme').selectOption('dark')
  expect(await bg()).toBe('rgb(23, 20, 15)')

  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await expect(page.getByLabel('Theme')).toHaveValue('dark')

  await page.getByLabel('Theme').selectOption('system')
  await expect(page.locator('html')).not.toHaveAttribute('data-theme', /.+/)
})

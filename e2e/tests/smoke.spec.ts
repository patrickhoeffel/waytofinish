import { expect, test } from '@playwright/test'

test('task list is the home page and accepts a commitment', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Commitments' })).toBeVisible()
  const title = `Call the weaver ${Date.now()}`
  await page.getByLabel('New commitment').fill(title)
  await page.getByRole('button', { name: 'Add' }).click()
  await expect(page.getByText(title)).toBeVisible()
  await page.locator('li', { hasText: title }).getByRole('button', { name: 'Done' }).click()
  await expect(page.getByText(title)).toHaveCount(0)
})

test('setup page lists the connector catalog', async ({ page }) => {
  await page.goto('/setup')
  await expect(page.getByRole('heading', { name: 'Connections' })).toBeVisible()
  await expect(page.getByText('Sign in with Google').first()).toBeVisible()
  await expect(page.getByText('Gmail', { exact: true })).toBeVisible()
  await expect(page.getByText('Google Messages (SMS)')).toBeVisible()
})

import { expect, test } from '@playwright/test'

test('Settings › AI lists the providers, offers the app’s AI, and catches a key pasted under the wrong provider', async ({ page }) => {
  await page.goto('/settings#ai')
  await expect(page.getByRole('heading', { name: 'AI', exact: true })).toBeVisible()
  for (const id of ['anthropic', 'openai', 'gemini', 'xai']) await expect(page.getByTestId(`ai-provider-${id}`)).toBeVisible()
  await expect(page.getByRole('radio', { name: /Way To Finish’s AI/ })).toBeVisible()
  // An Anthropic key under OpenAI is refused before anything is sent anywhere
  const openai = page.getByTestId('ai-provider-openai')
  await openai.getByRole('button', { name: 'Add key' }).click()
  await openai.getByLabel('OpenAI (GPT) API key').fill('sk-ant-api03-not-really-a-key')
  await openai.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByRole('alert').filter({ hasText: 'That key' })).toHaveText('That key looks like it’s from Anthropic (Claude), not OpenAI (GPT).')
  await expect(openai.getByText('No key.')).toBeVisible()
})

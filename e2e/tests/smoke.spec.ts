import { expect, test } from '@playwright/test'

test('three columns with the task list in the middle', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Sources' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Commitments' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Workspace' })).toBeVisible()
  const width = await page.locator('.col-tasks').evaluate((el) => el.getBoundingClientRect().width / window.innerWidth)
  expect(width).toBeGreaterThan(0.39)
  expect(width).toBeLessThan(0.41)
})

test('complete a task, find it under Completed, and uncomplete it', async ({ page }) => {
  await page.goto('/')
  const title = `Call the weaver ${Date.now()}`
  await page.getByLabel('New commitment').fill(title)
  await page.getByRole('button', { name: 'Add' }).click()
  await expect(page.locator('.tasks').getByText(title)).toBeVisible()

  await page.getByRole('button', { name: `Mark ${title} complete` }).click()
  await expect(page.locator('.tasks:not(.done)').getByText(title)).toHaveCount(0)
  await page.getByRole('button', { name: /Completed tasks/ }).click()
  const done = page.locator('.tasks.done li', { hasText: title })
  await expect(done).toContainText('Completed today')

  await page.getByRole('button', { name: `Uncomplete ${title}` }).click()
  await expect(page.locator('.tasks:not(.done)').getByText(title)).toBeVisible()
})

test('edit a task inline', async ({ page }) => {
  await page.goto('/')
  const title = `Draft brief ${Date.now()}`
  await page.getByLabel('New commitment').fill(title)
  await page.getByRole('button', { name: 'Add' }).click()

  await page.getByRole('button', { name: `Edit ${title}` }).click()
  await page.getByLabel('Title').fill(`${title} v2`)
  await page.getByLabel('Notes').fill('For the Thursday review')
  await page.getByLabel('Title').press('Enter')
  const row = page.locator('.task', { hasText: `${title} v2` })
  await expect(row).toContainText('For the Thursday review')

  await row.getByRole('button', { name: `${title} v2`, exact: true }).click()
  await page.getByLabel('Title').fill('should not save')
  await page.getByLabel('Title').press('Escape')
  await expect(page.locator('.task', { hasText: `${title} v2` })).toBeVisible()
})

test('move to later sets a due date and the task follows the period', async ({ page }) => {
  await page.goto('/')
  const title = `Renew passport ${Date.now()}`
  await page.getByLabel('New commitment').fill(title)
  await page.getByRole('button', { name: 'Add' }).click()
  await page.getByRole('button', { name: `Move ${title} to later` }).click()
  await page.getByRole('menuitem', { name: 'Tomorrow morning' }).click()
  // Today's view no longer shows it; tomorrow's does
  await expect(page.locator('.task', { hasText: title })).toHaveCount(0)
  await page.getByRole('region', { name: 'Calendar' }).getByRole('button', { name: 'Next' }).click()
  await expect(page.locator('.day-head', { hasText: 'Tomorrow' })).toBeVisible()
  await expect(page.locator('.task', { hasText: title })).toContainText('due tomorrow 9:00')
})

test('the feed has a header for today and a No date group', async ({ page }) => {
  await page.goto('/')
  await expect(page.locator('.day-head', { hasText: /^Today/ })).toBeVisible()
  const title = `Someday idea ${Date.now()}`
  await page.getByLabel('New commitment').fill(title)
  await page.getByRole('button', { name: 'Add' }).click()
  const noDate = page.locator('.day-section', { has: page.locator('.day-head', { hasText: 'No date' }) })
  await expect(noDate.getByText(title)).toBeVisible()
})

test('a task moved to next week is hidden until the strip shows that week', async ({ page }) => {
  await page.goto('/')
  const title = `Quarterly review ${Date.now()}`
  await page.getByLabel('New commitment').fill(title)
  await page.getByRole('button', { name: 'Add' }).click()
  await page.getByRole('button', { name: `Move ${title} to later` }).click()
  await page.getByRole('menuitem', { name: 'Next week' }).click()
  await expect(page.locator('.task', { hasText: title })).toHaveCount(0)

  const strip = page.getByRole('region', { name: 'Calendar' })
  await strip.getByRole('radiogroup', { name: 'Calendar range' }).getByRole('radio', { name: 'Week' }).click()
  await expect(page.locator('.task', { hasText: title })).toHaveCount(0)
  await strip.getByRole('button', { name: 'Next' }).click()
  await expect(page.locator('.task', { hasText: title })).toBeVisible()
  await expect(page.locator('.day-head').first()).toContainText('Mon')
  // No date and Overdue only appear when the period includes today
  await expect(page.locator('.day-head', { hasText: 'No date' })).toHaveCount(0)
  await strip.getByRole('button', { name: 'Today' }).click()
  await expect(page.locator('.day-head', { hasText: 'No date' })).toBeVisible()
})

test('workspace shows the selected task and switches groupings', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')
  const title = `Plan offsite ${Date.now()}`
  await page.getByLabel('New commitment').fill(title)
  await page.getByRole('button', { name: 'Add' }).click()
  await page.locator('.task', { hasText: title }).locator('.task-main').click()
  await expect(page.locator('.card.target')).toContainText(title)
  await expect(page.locator('.card.target')).toContainText('Added by you')

  await page.getByRole('radiogroup', { name: 'Workspace view' }).getByRole('radio', { name: 'Project' }).click()
  await expect(page.locator('.col-workspace')).toContainText('No project')
  await page.getByRole('radiogroup', { name: 'Group sources by' }).getByRole('radio', { name: 'People' }).click()
  await expect(page.getByRole('radiogroup', { name: 'Group sources by' }).getByRole('radio', { name: 'People' })).toHaveAttribute('aria-checked', 'true')
})

test('setup page lists the connector catalog', async ({ page }) => {
  await page.goto('/setup')
  await expect(page.getByRole('heading', { name: 'Connections' })).toBeVisible()
  await expect(page.getByText('Sign in with Google').first()).toBeVisible()
  await expect(page.getByText('Gmail', { exact: true })).toBeVisible()
  await expect(page.getByText('Google Messages (SMS)')).toBeVisible()
})

test('calendar strip spans the top and shows task due markers', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')
  const strip = page.getByRole('region', { name: 'Calendar' })
  await expect(strip).toBeVisible()
  const box = await strip.boundingBox()
  expect(box!.width).toBeGreaterThan(1400)
  await expect(strip.getByRole('link', { name: 'Connect Google Calendar' })).toBeVisible()

  const title = `Call dentist ${Date.now()}`
  await page.getByLabel('New commitment').fill(title)
  await page.getByRole('button', { name: 'Add' }).click()
  await page.getByRole('button', { name: `Move ${title} to later` }).click()
  await page.getByRole('menuitem', { name: 'In 3 hours' }).click()
  await strip.getByRole('radiogroup', { name: 'Calendar range' }).getByRole('radio', { name: 'Week' }).click()
  await expect(strip.getByRole('button', { name: `Task due: ${title}` })).toBeAttached()

  await strip.getByRole('button', { name: 'Hide calendar' }).click()
  await expect(strip.locator('.cal-scroll')).toHaveCount(0)
  await strip.getByRole('button', { name: 'Show calendar' }).click()
})

test('delete a task after confirming', async ({ page }) => {
  await page.goto('/')
  const title = `Junk task ${Date.now()}`
  await page.getByLabel('New commitment').fill(title)
  await page.getByRole('button', { name: 'Add' }).click()
  await page.getByRole('button', { name: `Delete ${title}`, exact: true }).click()
  const dialog = page.getByRole('dialog', { name: `Delete ${title}?` })
  await expect(dialog).toContainText('Delete this task?')
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(page.locator('.task', { hasText: title })).toBeVisible()
  await page.getByRole('button', { name: `Delete ${title}`, exact: true }).click()
  await page.getByRole('dialog', { name: `Delete ${title}?` }).getByRole('button', { name: 'Delete' }).click()
  await expect(page.locator('.task', { hasText: title })).toHaveCount(0)
  await page.reload()
  await expect(page.locator('.task', { hasText: title })).toHaveCount(0)
})

test('column dividers resize, respect limits, remember, and reset', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')
  const share = (cls: string) => page.locator(cls).evaluate((el) => el.getBoundingClientRect().width / el.parentElement!.getBoundingClientRect().width)
  const left = page.getByRole('separator', { name: 'Resize sources and tasks' })
  const box = (await left.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + 300)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2 - 144, box.y + 300, { steps: 5 })
  await page.mouse.up()
  expect(await share('.col-sources')).toBeCloseTo(0.2, 1)
  expect(await share('.col-tasks')).toBeCloseTo(0.5, 1)
  expect(await share('.col-workspace')).toBeCloseTo(0.3, 1)

  await left.focus()
  await page.keyboard.press('Home')
  expect(await share('.col-sources')).toBeCloseTo(0.15, 1)

  await page.reload()
  expect(await share('.col-sources')).toBeCloseTo(0.15, 1)

  await page.getByRole('separator', { name: 'Resize sources and tasks' }).dblclick()
  expect(await share('.col-tasks')).toBeCloseTo(0.4, 1)
})

test('sources can be grouped by tags', async ({ page }) => {
  await page.goto('/')
  const group = page.getByRole('radiogroup', { name: 'Group sources by' })
  await group.getByRole('radio', { name: 'Tags' }).click()
  await expect(group.getByRole('radio', { name: 'Tags' })).toHaveAttribute('aria-checked', 'true')
  await expect(page.getByRole('heading', { name: 'Sources' })).toBeVisible()
  await page.reload()
  await expect(page.getByRole('radiogroup', { name: 'Group sources by' }).getByRole('radio', { name: 'Tags' })).toHaveAttribute('aria-checked', 'true')
})

test('senders page offers review filters, Classify now and tags', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('link', { name: 'Senders' }).click()
  await expect(page.getByRole('heading', { name: 'Senders' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Classify now' })).toBeVisible()
  await expect(page.getByRole('radiogroup', { name: 'Show senders' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Tags' })).toBeVisible()
  await expect(page.getByLabel('New tag', { exact: true })).toBeVisible()
  await expect(page.getByLabel('New tag description')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Re-tag recent mail' })).toBeVisible()
})

test('workspace target groups are collapsible and remember their state', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')
  const title = `Grouped task ${Date.now()}`
  await page.getByLabel('New commitment').fill(title)
  await page.getByRole('button', { name: 'Add' }).click()
  await page.getByRole('radiogroup', { name: 'Workspace view' }).getByRole('radio', { name: 'Project' }).click()
  const ws = page.locator('.col-workspace')
  await expect(ws.getByRole('button', { name: 'Expand No project' })).toBeVisible()
  await expect(ws.getByText(title)).toHaveCount(0)
  await ws.getByRole('button', { name: 'Expand No project' }).click()
  await expect(ws.getByText(title)).toBeVisible()
  await page.reload()
  await page.getByRole('radiogroup', { name: 'Workspace view' }).getByRole('radio', { name: 'Project' }).click()
  await expect(page.locator('.col-workspace').getByText(title)).toBeVisible()
})

test('add a tag from the Tags view', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')
  await page.getByRole('radiogroup', { name: 'Group sources by' }).getByRole('radio', { name: 'Tags' }).click()
  const name = `Board ${Date.now() % 10000}`
  await page.getByLabel('New tag name').fill(name)
  await page.getByRole('button', { name: 'Add tag' }).click()
  await expect(page.locator('.col-sources').getByText(name, { exact: true })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Manage tags' })).toHaveAttribute('href', '/triage#tags')
})

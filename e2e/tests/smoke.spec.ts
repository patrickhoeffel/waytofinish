import { expect, test } from '@playwright/test'

test('three columns with the to-do list in the middle', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Sources' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'To do' })).toBeVisible()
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
  const row = page.locator('.todo-row', { hasText: title })
  await expect(row).toBeVisible()
  await expect(row.locator('.verb-tag')).toHaveText('Do')

  await page.getByRole('button', { name: `Done: ${title}` }).click()
  await expect(row).toHaveCount(0)
  await expect(page.locator('.undo-toast')).toContainText('Done')
  await page.getByRole('button', { name: /Recently completed/ }).click()
  const done = page.locator('.tasks.done li', { hasText: title })
  await expect(done).toContainText('Completed today')
  await expect(page.locator('.tasks.done .done-day').first()).toHaveText('Today')

  await page.getByRole('button', { name: `Uncomplete ${title}` }).click()
  await expect(page.locator('.todo-row', { hasText: title })).toBeVisible()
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
  await expect(page.locator('.todo-row', { hasText: `${title} v2` })).toBeVisible()

  await page.getByRole('button', { name: `Edit ${title} v2` }).click()
  await page.getByLabel('Title').fill('should not save')
  await page.getByLabel('Title').press('Escape')
  await expect(page.locator('.todo-row', { hasText: `${title} v2` })).toBeVisible()
})

test('Later in the Workspace moves a task to tomorrow morning', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')
  const title = `Renew passport ${Date.now()}`
  await page.getByLabel('New commitment').fill(title)
  await page.getByRole('button', { name: 'Add' }).click()
  await page.locator('.todo-row', { hasText: title }).locator('.todo-main').click()
  const bar = page.getByRole('group', { name: `Finish: ${title}` })
  await bar.getByRole('button', { name: 'Later' }).click()
  // Tomorrow morning lands in the Tomorrow group
  const tomorrow = page.locator('.todo-group.tomorrow')
  await expect(tomorrow.locator('.todo-row', { hasText: title })).toContainText('tomorrow 9:00')
  await expect(page.locator('.todo-head', { hasText: 'Tomorrow' })).toBeVisible()
})

test('groups: Today for what is due today, Later for the rest', async ({ page }) => {
  await page.goto('/')
  const stamp = Date.now()
  const soon = new Date(Date.now() + 30 * 60_000).toISOString()
  await page.request.post('/api/commitments', { data: { title: `Due soon ${stamp}`, priority: 0, dueAt: soon } })
  await page.request.post('/api/commitments', { data: { title: `Someday idea ${stamp}`, priority: 0 } })
  await page.reload()
  await expect(page.locator('.todo-group.today .todo-row', { hasText: `Due soon ${stamp}` })).toBeVisible()
  await expect(page.locator('.todo-group.later .todo-row', { hasText: `Someday idea ${stamp}` })).toBeVisible()
  await expect(page.locator('.todo-head', { hasText: 'Today' })).toBeVisible()
})

test('the Workspace shows the selected item and is never a second list', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')
  const title = `Plan offsite ${Date.now()}`
  await page.getByLabel('New commitment').fill(title)
  await page.getByRole('button', { name: 'Add' }).click()
  await page.locator('.todo-row', { hasText: title }).locator('.todo-main').click()
  await expect(page.locator('.card.target')).toContainText(title)
  await expect(page.locator('.card.target')).toContainText('Added by you')
  const views = page.getByRole('radiogroup', { name: 'Workspace view' }).getByRole('radio')
  await expect(views).toHaveText(['Task', 'Chat'])
  await expect(page.getByRole('group', { name: `Finish: ${title}` }).getByRole('button', { name: 'Done' })).toBeVisible()
  await page.getByRole('radiogroup', { name: 'Group sources by' }).getByRole('radio', { name: 'People' }).click()
  await expect(page.getByRole('radiogroup', { name: 'Group sources by' }).getByRole('radio', { name: 'People' })).toHaveAttribute('aria-checked', 'true')
})

test('setup page lists the connector catalog', async ({ page }) => {
  await page.goto('/settings#setup')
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
  await page.request.post('/api/commitments', { data: { title, priority: 0, dueAt: new Date(Date.now() + 3 * 3_600_000).toISOString() } })
  await page.reload()
  // Tasks loaded first, so a missing marker means another week, not a list still loading
  await expect(page.getByText(title).first()).toBeVisible()
  await strip.getByRole('radiogroup', { name: 'Calendar range' }).getByRole('radio', { name: 'Week', exact: true }).click()
  // "In 3 hours" late on a Saturday lands in next week (weeks start Sunday): look there too
  const marker = strip.getByRole('button', { name: `Task due: ${title}` })
  if (!(await marker.count())) await strip.getByRole('button', { name: 'Next' }).click()
  await expect(marker).toBeAttached()

  await strip.getByRole('button', { name: 'Hide calendar' }).click()
  await expect(strip.locator('.cal-scroll')).toHaveCount(0)
  await strip.getByRole('button', { name: 'Show calendar' }).click()
})

test('Week runs Sunday to Saturday, Work Week Monday to Friday, and both step a week at a time', async ({ page }) => {
  await page.goto('/')
  const strip = page.getByRole('region', { name: 'Calendar' })
  const range = strip.getByRole('radiogroup', { name: 'Calendar range' })
  await expect(range.getByRole('radio')).toHaveText(['Day', 'Week', 'Work Week'])
  const title = strip.locator('.cal-head strong').first()
  const span = async () => {
    const [a, b] = (await title.textContent())!.split(' – ').map((s) => new Date(`${s} ${new Date().getFullYear()}`))
    return { from: a!.getDay(), to: b!.getDay(), days: Math.round((b!.getTime() - a!.getTime()) / 86_400_000) }
  }
  await range.getByRole('radio', { name: 'Week', exact: true }).click()
  expect(await span()).toMatchObject({ from: 0, to: 6 })
  await range.getByRole('radio', { name: 'Work Week' }).click()
  expect(await span()).toMatchObject({ from: 1, to: 5 })
  const before = await title.textContent()
  await strip.getByRole('button', { name: 'Next' }).click()
  await expect(title).not.toHaveText(before!)
  expect(await span()).toMatchObject({ from: 1, to: 5 })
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
  await expect(page.locator('.todo-row', { hasText: title })).toBeVisible()
  await page.getByRole('button', { name: `Delete ${title}`, exact: true }).click()
  await page.getByRole('dialog', { name: `Delete ${title}?` }).getByRole('button', { name: 'Delete' }).click()
  await expect(page.locator('.todo-row', { hasText: title })).toHaveCount(0)
  await page.reload()
  await expect(page.locator('.todo-row', { hasText: title })).toHaveCount(0)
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

test('senders section offers review filters, Classify now and tags', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('link', { name: 'Settings', exact: true }).click()
  await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('link', { name: /Senders/ }).click()
  await expect(page.getByRole('heading', { name: 'Senders' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Classify now' })).toBeVisible()
  await expect(page.getByRole('radiogroup', { name: 'Show senders' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Tags' })).toBeVisible()
  await expect(page.getByLabel('New tag', { exact: true })).toBeVisible()
  await expect(page.getByLabel('New tag description')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Re-tag recent mail' })).toBeVisible()
})

test('add a tag from the Tags view', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')
  await page.getByRole('radiogroup', { name: 'Group sources by' }).getByRole('radio', { name: 'Tags' }).click()
  const name = `Board ${Date.now() % 10000}`
  await page.getByLabel('New tag name').fill(name)
  await page.getByRole('button', { name: 'Add tag' }).click()
  await expect(page.locator('.col-sources').getByText(name, { exact: true })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Manage tags' })).toHaveAttribute('href', '/settings#tags')
})

test('meeting materials, a reading checklist and a Teams join link', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')
  // Empty state: a plain task shows no materials section
  const title = `Board review ${Date.now()}`
  await page.getByLabel('New commitment').fill(title)
  await page.getByRole('button', { name: 'Add' }).click()
  const row = page.locator('.todo-row', { hasText: title })
  await row.locator('.todo-main').click()
  await expect(page.locator('.card.target')).toContainText(title)
  await expect(page.locator('.card.target .materials')).toHaveCount(0)

  // The same task, faked as a meeting with material from the inbox
  const now = new Date()
  const iso = (min: number) => new Date(now.getTime() + min * 60_000).toISOString()
  const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`
  const from = { messageId: id(9), title: 'Board pack', sender: 'Cyndy Sherwood <cyndy@example.com>', at: iso(-120) }
  const doc = (n: number, o: Record<string, unknown>) => ({ id: id(n), mimeType: null, size: null, url: null, actionable: false, opened: false, from, ...o })
  const materials = [
    doc(1, { kind: 'file', provider: 'gmail-attachment', name: 'Q3 financials.pdf', mimeType: 'application/pdf', size: 245_760, opened: true }),
    doc(2, { kind: 'link', provider: 'google-sheet', name: 'Budget 2027', url: 'https://docs.google.com/spreadsheets/d/x' }),
    doc(3, { kind: 'link', provider: 'docusign', name: 'Sign the resolution', url: 'https://example.com/sign', actionable: true }),
  ]
  const base = { summary: null, dueAt: null, startsAt: null, endsAt: null, isAllDay: false, priority: 0, updatedAt: iso(0) }
  await page.route(/\/api\/workspace\/tasks\/[0-9a-f-]+$/, async (route) => {
    const taskId = route.request().url().split('/').pop()!
    await route.fulfill({
      json: {
        task: { ...base, id: taskId, title, status: 'open', kind: 'meeting', startsAt: iso(60), endsAt: iso(120) },
        direction: null, evidence: null, owedTo: null, waitingOn: null, project: null, messages: [],
        meeting: { eventId: id(8), taskId, title, start: iso(60), end: iso(120), location: null, url: null, meetUrl: 'https://teams.microsoft.com/l/meetup-join/x', attendees: 4, response: 'accepted', calendar: 'Work', cancelled: false, joinProvider: 'teams', joinFrom: "Cyndy Sherwood's email" },
        prep: [{ ...base, id: id(7), title: 'Read the board pack', status: 'open', kind: 'prep', checklist: materials.map((d, i) => ({ documentId: d.id, label: d.name, done: i < 2 })) }],
        followups: [], relatedMessages: [], materials,
      },
    })
  })
  await page.reload()
  await page.locator('.todo-row', { hasText: title }).locator('.todo-main').click()

  const card = page.locator('.meeting-card')
  await expect(card.getByRole('link', { name: 'Join on Microsoft Teams' })).toBeVisible()
  await expect(card).toContainText("link from Cyndy Sherwood's email")
  await expect(card.locator('.materials').first()).toContainText('Materials · 3')
  await expect(card).toContainText('240 KB')
  await expect(card).toContainText('from Cyndy Sherwood')
  await expect(card.getByText('2 of 3 read')).toBeVisible()

  // The checklist expands; an actionable link asks before opening and Cancel opens nothing
  await card.getByRole('button', { name: 'Checklist for Read the board pack' }).click()
  await expect(card.getByRole('list', { name: 'Checklist for Read the board pack' }).getByRole('checkbox')).toHaveCount(3)
  const popups: unknown[] = []
  page.on('popup', (p) => popups.push(p))
  await card.locator('.doc-list').getByRole('button', { name: 'Open Sign the resolution' }).click()
  const confirm = card.getByRole('group', { name: 'Confirm opening Sign the resolution' })
  await expect(confirm).toContainText('This link does something when opened. Open anyway?')
  await confirm.getByRole('button', { name: 'Cancel' }).click()
  await expect(confirm).toHaveCount(0)
  expect(popups).toHaveLength(0)
})

test('the filter narrows the to-do list to matching terms', async ({ page }) => {
  await page.goto('/')
  const stamp = Date.now()
  const a = `Renew Café permit ${stamp}`
  const b = `Call plumber ${stamp}`
  for (const t of [a, b]) {
    await page.getByLabel('New commitment').fill(t)
    await page.getByRole('button', { name: 'Add' }).click()
    await expect(page.locator('.todo-row', { hasText: t })).toBeVisible()
  }
  const filter = page.getByLabel('Filter to-do list')
  // Terms are all required, accent-insensitive and in any order
  await filter.fill(`permit cafe ${stamp}`)
  await expect(page.locator('.todo-row', { hasText: a })).toBeVisible()
  await expect(page.locator('.todo-row', { hasText: b })).toHaveCount(0)
  await filter.fill(`nothing-like-this-${stamp}`)
  await expect(page.getByText(/Nothing matches/)).toBeVisible()
  await filter.press('Escape')
  await expect(filter).toHaveValue('')
  await expect(page.locator('.todo-row', { hasText: b })).toBeVisible()
})

test('the list is not tied to a day: a task due in a month is in Upcoming (Later is only undated)', async ({ page }) => {
  await page.goto('/')
  const title = `Board retreat booking ${Date.now()}`
  await page.request.post('/api/commitments', { data: { title, priority: 0, dueAt: new Date(Date.now() + 30 * 86_400_000).toISOString() } })
  await page.reload()
  await expect(page.locator('.todo-group.upcoming .todo-row', { hasText: title })).toBeVisible()
  await page.getByLabel('Filter to-do list').fill('retreat booking')
  await expect(page.locator('.todo-row', { hasText: title })).toBeVisible()
})

test('clicking a meeting in the calendar strip opens it in the Workspace', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')
  const title = `Weekly sync ${Date.now()}`
  const created = page.waitForResponse((r) => r.url().endsWith('/api/commitments') && r.request().method() === 'POST')
  await page.getByLabel('New commitment').fill(title)
  await page.getByRole('button', { name: 'Add' }).click()
  const taskId = ((await (await created).json()) as { id: string }).id

  // The strip shows a meeting whose task is that one
  const start = new Date(Date.now() + 30 * 60_000)
  const end = new Date(start.getTime() + 60 * 60_000)
  await page.route(/\/api\/calendar\/events\?/, (route) => route.fulfill({
    json: { connected: 1, errors: [], events: [{
      id: 'evt-1', taskId, title, start: start.toISOString(), end: end.toISOString(), allDay: false, location: null, url: null,
      meetUrl: null, attendees: 4, response: 'accepted', calendar: { id: 'primary', name: 'Work', account: 'me@example.com', color: null, owned: true },
    }] },
  }))
  const strip = page.getByRole('region', { name: 'Calendar' })
  await strip.getByRole('button', { name: 'Next', exact: true }).click()
  await strip.getByRole('button', { name: 'Today', exact: true }).click()

  await page.locator('.cal-event', { hasText: title }).click()
  const row = page.locator(`.todo-row[data-todo-id="task:${taskId}"]`)
  await expect(row).toHaveClass(/selected/)
  await expect(page.locator('.cal-pop')).toHaveCount(0)
  await expect(page.locator('.card.target')).toContainText(title)
})

test('Settings can turn off the delete confirmation', async ({ page }) => {
  // Start from the default, whatever an earlier test left behind
  await page.request.patch('/api/me/preferences', { data: { confirmDelete: true } })
  await page.goto('/settings')
  const toggle = page.getByRole('switch', { name: /Confirm before deleting/ })
  await expect(toggle).toBeChecked()
  await toggle.uncheck()
  await expect(toggle).not.toBeChecked()
  // It is saved to the account, not just this page
  await page.reload()
  await expect(page.getByRole('switch', { name: /Confirm before deleting/ })).not.toBeChecked()

  try {
    await page.getByRole('link', { name: 'Tasks', exact: true }).click()
    const title = `Throwaway ${Date.now()}`
    await page.getByLabel('New commitment').fill(title)
    await page.getByRole('button', { name: 'Add' }).click()
    await page.getByRole('button', { name: `Delete ${title}` }).click()
    await expect(page.getByRole('dialog', { name: `Delete ${title}?` })).toHaveCount(0)
    await expect(page.locator('.todo-row', { hasText: title })).toHaveCount(0)
  } finally {
    // Put it back so other tests see the default
    await page.request.patch('/api/me/preferences', { data: { confirmDelete: true } })
  }
})

test('drag the calendar strip to pan it; a plain click still opens an event', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 800 })
  const start = new Date(); start.setHours(13, 0, 0, 0)
  const end = new Date(start.getTime() + 60 * 60_000)
  await page.route(/\/api\/calendar\/events\?/, (route) => route.fulfill({
    json: { connected: 1, errors: [], events: [{
      id: 'evt-drag', taskId: null, title: 'Lunch and learn', start: start.toISOString(), end: end.toISOString(), allDay: false, location: null, url: null,
      meetUrl: null, attendees: 1, response: 'accepted', calendar: { id: 'c', name: 'Shared', account: 'me@example.com', color: null, owned: false },
    }] },
  }))
  await page.goto('/')
  const strip = page.locator('.cal-scroll')
  const event = page.locator('.cal-event', { hasText: 'Lunch and learn' })
  await expect(event).toBeVisible()
  const scrollLeft = () => strip.evaluate((el) => el.scrollLeft)
  const box = (await strip.boundingBox())!
  const y = box.y + box.height - 10

  // Start mid-day: the strip opens scrolled to now, which may already be the end of the day
  await strip.evaluate((el) => { el.scrollLeft = (el.scrollWidth - el.clientWidth) / 2 })
  // Drag left across empty space: the strip moves the other way, continuously
  const before = await scrollLeft()
  await page.mouse.move(box.x + box.width * 0.7, y)
  await page.mouse.down()
  for (let i = 1; i <= 10; i++) await page.mouse.move(box.x + box.width * 0.7 - i * 30, y)
  await expect.poll(scrollLeft).toBeGreaterThan(before + 250)
  await page.mouse.up()
  // and back to the right
  const mid = await scrollLeft()
  await page.mouse.move(box.x + box.width * 0.3, y)
  await page.mouse.down()
  for (let i = 1; i <= 5; i++) await page.mouse.move(box.x + box.width * 0.3 + i * 30, y)
  await page.mouse.up()
  await expect.poll(scrollLeft).toBeLessThan(mid)

  // A drag that starts on an event pans and does not open it
  await event.scrollIntoViewIfNeeded()
  const eb = (await event.boundingBox())!
  await page.mouse.move(eb.x + 10, eb.y + eb.height / 2)
  await page.mouse.down()
  for (let i = 1; i <= 6; i++) await page.mouse.move(eb.x + 10 - i * 20, eb.y + eb.height / 2)
  await page.mouse.up()
  await expect(page.locator('.cal-pop')).toHaveCount(0)

  // A plain click still does
  await event.click()
  await expect(page.locator('.cal-pop')).toContainText('Lunch and learn')
})

test('define a project, describe it, and put a task in it', async ({ page }) => {
  const name = `Board ${Date.now()}`
  await page.goto('/settings#projects')
  await page.getByLabel('New project name').fill(name)
  await page.getByLabel('What belongs in this project').fill('Agendas, monthly reports and minutes')
  await page.getByRole('button', { name: 'Add project' }).click()
  await expect(page.getByLabel(`Rename ${name}`)).toHaveValue(name)
  await expect(page.getByLabel(`What belongs in ${name}`)).toHaveValue('Agendas, monthly reports and minutes')
  // The same name again is refused
  await page.getByLabel('New project name').fill(name.toLowerCase())
  await page.getByRole('button', { name: 'Add project' }).click()
  await expect(page.locator('#projects').getByRole('alert')).toContainText('already have a project')

  await page.getByRole('link', { name: 'Tasks', exact: true }).click()
  const title = `Read the reports ${Date.now()}`
  await page.getByLabel('New commitment').fill(title)
  await page.getByRole('button', { name: 'Add' }).click()
  await page.getByRole('button', { name: `Edit ${title}` }).click()
  await page.getByLabel('Project').selectOption({ label: name })
  await page.getByRole('button', { name: 'Save' }).click()
  await page.locator('.todo-row', { hasText: title }).locator('.todo-main').click()
  await expect(page.locator('.card.target')).toContainText(name)

  // It counts on the Projects page, and deleting the project keeps the task
  await page.goto('/settings#projects')
  const row = page.locator('.project-row', { has: page.getByLabel(`Rename ${name}`) })
  await expect(row).toContainText('1 open')
  await row.getByRole('button', { name: `Delete ${name}` }).click()
  await row.getByRole('button', { name: 'Delete project' }).click()
  await expect(page.getByLabel(`Rename ${name}`)).toHaveCount(0)
  await page.getByRole('link', { name: 'Tasks', exact: true }).click()
  await expect(page.locator('.todo-row', { hasText: title })).toBeVisible()
  await page.locator('.todo-row', { hasText: title }).locator('.todo-main').click()
  await expect(page.locator('.card.target')).not.toContainText(name)
})

test('Settings is one page; the section nav jumps to each section and old addresses redirect', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto('/')
  // The top bar has only Tasks and Settings
  const top = page.locator('nav.topbar')
  for (const gone of ['Senders', 'Projects', 'Setup']) await expect(top.getByRole('link', { name: gone, exact: true })).toHaveCount(0)
  await top.getByRole('link', { name: 'Settings', exact: true }).click()
  const nav = page.getByRole('navigation', { name: 'Settings sections' })
  const sections = ['Account', 'Setup', 'AI', 'Senders', 'Tags', 'Projects', 'Chat', 'Preferences']
  await expect(nav.getByRole('link')).toHaveText(sections.map((s) => new RegExp(`^${s}`)))
  for (const name of ['Setup', 'AI', 'Tags', 'Chat', 'Preferences', 'Projects', 'Senders', 'Account']) {
    await nav.getByRole('link', { name: new RegExp(`^${name}`) }).click()
    const id = name.toLowerCase()
    await expect(page).toHaveURL(new RegExp(`/settings#${id}$`))
    await expect(nav.getByRole('link', { name: new RegExp(`^${name}`) })).toHaveAttribute('aria-current', 'true')
    // The section's heading is at the top of the window, under the sticky top bar
    await expect.poll(() => page.locator(`#${id}-heading`).evaluate((el) => Math.round(el.getBoundingClientRect().top))).toBeLessThan(140)
    await expect.poll(() => page.locator(`#${id}-heading`).evaluate((el) => Math.round(el.getBoundingClientRect().top))).toBeGreaterThan(40)
  }
  // Old addresses land on their section, keeping a sign-in result in the query
  await page.goto('/setup?oauth_error=Denied')
  await expect(page).toHaveURL(/\/settings#setup$/)
  await expect(page.getByText('Denied')).toBeVisible()
  await page.goto('/triage#tags')
  await expect(page).toHaveURL(/\/settings#tags$/)
  await page.goto('/projects')
  await expect(page).toHaveURL(/\/settings#projects$/)
  await expect(nav.getByRole('link', { name: /^Projects/ })).toHaveAttribute('aria-current', 'true')
})

test('the avatar menu: keyboard, About with your user id, and the Account section', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto('/')
  const top = page.locator('nav.topbar')
  // The top bar is the name, Tasks, Settings and the avatar; the pickers moved to Settings
  await expect(top.getByLabel('Time zone')).toHaveCount(0)
  await expect(top.getByLabel('Theme')).toHaveCount(0)
  const avatar = top.getByRole('button', { name: /^Account:/ })
  await expect(avatar).toHaveAttribute('aria-haspopup', 'menu')
  await avatar.focus()
  await page.keyboard.press('Enter')
  const menu = page.getByRole('menu', { name: 'Account' })
  await expect(menu).toBeVisible()
  await expect(menu).toContainText('Local mode · no sign-in')
  await expect(menu.getByRole('menuitem', { name: 'Settings' })).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(menu.getByRole('menuitem', { name: /^About/ })).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(menu.getByRole('menuitem', { name: 'Settings' })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(menu).toHaveCount(0)
  await expect(avatar).toBeFocused()
  // Clicking elsewhere closes it too
  await avatar.click()
  await expect(menu).toBeVisible()
  await page.mouse.click(5, 300)
  await expect(menu).toHaveCount(0)

  // About: version, mode and your user id; Esc closes
  await avatar.click()
  await menu.getByRole('menuitem', { name: /^About/ }).click()
  const about = page.getByRole('dialog', { name: /^About/ })
  await expect(about).toContainText('development')
  await expect(about).toContainText('Local')
  await expect(about.locator('.user-id')).toHaveText(/^[0-9a-f-]{36}$/)
  const id = await about.locator('.user-id').textContent()
  await page.keyboard.press('Escape')
  await expect(about).toHaveCount(0)

  // Settings › Account shows the same id; local mode has no delete
  await avatar.click()
  await menu.getByRole('menuitem', { name: 'Settings' }).click()
  await expect(page).toHaveURL(/\/settings#account$/)
  const account = page.locator('#account')
  await expect(account.locator('.user-id')).toHaveText(id!)
  await expect(account.getByRole('button', { name: /Delete account/ })).toHaveCount(0)
  await account.getByLabel('Name').fill('Pat Local')
  await account.getByLabel('Name').press('Enter')
  await expect(account.getByRole('status')).toHaveText('Saved.')
  await expect(avatar).toHaveText('PL')
  await account.getByLabel('Name').fill('')
  await account.getByLabel('Name').press('Enter')

  // Display: time zone and theme now live in Preferences
  const display = page.getByRole('group', { name: 'Display' })
  await expect(display.getByLabel('Time zone')).toBeVisible()
  await display.getByLabel('Theme').selectOption('dark')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await display.getByLabel('Theme').selectOption('system')
})

test('chat in the Workspace column: streamed reply, memory with Undo, Stop, and a blocked message', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const sse = (events: object[]) => events.map((e) => `event: ${(e as { type: string }).type}\ndata: ${JSON.stringify(e)}\n\n`).join('')
  const id = (n: number) => `00000000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`
  let mode: 'reply' | 'hang' | 'blocked' = 'reply'
  const forgotten: string[] = []
  await page.route(/\/api\/chat\/threads\/[0-9a-f-]+\/messages$/, async (route) => {
    if (route.request().method() !== 'POST') return route.continue()
    if (mode === 'hang') { await new Promise((r) => setTimeout(r, 4000)); return route.abort().catch(() => {}) }
    const body = mode === 'blocked'
      ? sse([{ type: 'start', userMessageId: id(3), blocked: true }, { type: 'text', text: "I can't help with that one." }, { type: 'done', messageId: id(4), title: 'Plan' }])
      : sse([
        { type: 'start', userMessageId: id(1), blocked: false },
        { type: 'status', text: 'Looking at your tasks…' },
        { type: 'text', text: 'You have **two** things today:\n' },
        { type: 'text', text: '- Send the deck\n- Call Dana <script>alert(1)</script>' },
        { type: 'memory', memory: { id: id(9), content: 'Prefers mornings' } },
        { type: 'done', messageId: id(2), title: 'Plan my day' },
      ])
    await route.fulfill({ status: 200, headers: { 'content-type': 'text/event-stream' }, body })
  })
  await page.route(/\/api\/chat\/memories\/[0-9a-f-]+$/, async (route) => { forgotten.push(route.request().url().split('/').pop()!); await route.fulfill({ json: { ok: true } }) })

  await page.goto('/')
  await page.getByRole('radiogroup', { name: 'Workspace view' }).getByRole('radio', { name: 'Chat' }).click()
  const chat = page.getByLabel('Chat', { exact: true }).first()
  await expect(page.getByRole('button', { name: "What's on my plate today?" })).toBeVisible()
  const box = page.getByLabel('Message the assistant')
  await box.fill('Plan my day')
  await box.press('Enter')
  const reply = page.locator('.chat-msg.assistant').last()
  await expect(reply.locator('strong')).toHaveText('two')
  await expect(reply.locator('li')).toHaveCount(2)
  // Markup in a reply is shown as text, never run
  await expect(reply).toContainText('<script>alert(1)</script>')
  await expect(reply.locator('script')).toHaveCount(0)
  await expect(reply.locator('.chat-chip')).toContainText('Remembered: Prefers mornings')
  await reply.getByRole('button', { name: 'Undo' }).click()
  await expect(reply.locator('.chat-chip')).toContainText('Forgotten')
  expect(forgotten).toEqual([id(9)])
  await expect(reply.getByRole('button', { name: 'Copy reply' })).toBeVisible()
  // The new chat got its title and stays selected
  await expect(page.getByRole('combobox', { name: 'Chat' })).toHaveValue(/[0-9a-f-]{36}/)

  // Shift+Enter is a new line, not a send; Stop cancels a reply in progress
  mode = 'hang'
  await box.fill('Line one')
  await box.press('Shift+Enter')
  await box.type('line two')
  await expect(box).toHaveValue('Line one\nline two')
  await box.press('Enter')
  await page.getByRole('button', { name: 'Stop' }).click()
  await expect(page.locator('.chat-msg.assistant').last()).toContainText('(stopped)')
  await expect(page.getByRole('button', { name: 'Send' })).toBeVisible()

  // A blocked message is marked and answered with the fixed reply
  mode = 'blocked'
  await box.fill('something not allowed')
  await box.press('Enter')
  await expect(page.locator('.chat-msg.user.blocked')).toContainText('Not sent to the assistant')
  await expect(page.locator('.chat-msg.assistant').last()).toContainText("I can't help with that one.")

  // Selecting a task keeps the chat open and offers the way back
  const title = `Chat side task ${Date.now()}`
  await page.getByLabel('New commitment').fill(title)
  await page.getByRole('button', { name: 'Add' }).click()
  await page.locator('.todo-row', { hasText: title }).locator('.todo-main').click()
  await expect(page.getByLabel('Message the assistant')).toBeVisible()
  await page.getByRole('button', { name: new RegExp(`Back to task: ${title}`) }).click()
  await expect(page.locator('.card.target')).toContainText(title)
  void chat
})

test('Settings › Chat has the memory switch and the memory list', async ({ page }) => {
  await page.goto('/settings#chat')
  await expect(page.getByRole('heading', { name: 'Chat', exact: true })).toBeVisible()
  await expect(page.getByRole('switch', { name: /Remember things across chats/ })).toBeChecked()
  await expect(page.getByText('Nothing remembered yet.')).toBeVisible()
})

test('Account: Delete account is a quiet button that opens in place, and Cancel closes it', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  // Local mode has nothing to delete, so present a signed-in cloud account; nothing is deleted here
  const deletes: string[] = []
  await page.route(/\/api\/me$/, async (route) => {
    if (route.request().method() === 'DELETE') { deletes.push('me'); return route.fulfill({ status: 500, json: { error: 'not in tests' } }) }
    if (route.request().method() !== 'GET') return route.continue()
    await route.fulfill({ json: { id: '00000000-0000-4000-8000-000000000001', kind: 'email', contact: 'pat@example.com', displayName: 'Pat', role: 'user', mode: 'cloud', provider: 'password' } })
  })
  await page.goto('/settings#account')
  const account = page.locator('#account')
  const trigger = account.getByRole('button', { name: 'Delete account…' })
  await expect(trigger).toBeVisible()
  // One panel, no separate red card, and the explanation is hidden until asked for
  await expect(account.locator('.danger-zone')).toHaveCount(0)
  await expect(account.getByText(/This cannot be undone/)).toHaveCount(0)
  // Lower right of the details panel, level with Sign out
  const card = await account.locator('.card').first().boundingBox()
  const t = await trigger.boundingBox()
  expect(t!.x + t!.width).toBeGreaterThan(card!.x + card!.width - 40)
  await trigger.click()
  const panel = account.getByRole('group', { name: 'Delete account' })
  await expect(panel).toContainText('This cannot be undone')
  await expect(panel.getByLabel(/Type delete to confirm/)).toBeFocused()
  await expect(panel.getByRole('button', { name: 'Delete my account' })).toBeDisabled()
  await panel.getByLabel(/Type delete to confirm/).fill('delete')
  await expect(panel.getByRole('button', { name: 'Delete my account' })).toBeEnabled()
  await panel.getByRole('button', { name: 'Cancel' }).click()
  await expect(panel).toHaveCount(0)
  await expect(trigger).toBeVisible()
  expect(deletes).toEqual([])
})

test('the Sync button syncs every source and says how current things are; background sync can be turned off', async ({ page }) => {
  await page.request.patch('/api/me/preferences', { data: { autoSync: true } })
  let synced = 0
  await page.route(/\/api\/sync$/, async (route) => {
    if (route.request().method() === 'POST') { synced++; await route.fulfill({ json: { connections: 3, failed: 0, fetched: 4, proposed: 1, needsSignIn: [], errors: [] } }) }
    else await route.fulfill({ json: { lastSyncedAt: new Date(Date.now() - 4 * 60_000).toISOString(), connections: 3, needsSignIn: ['pat@example.com'] } })
  })
  await page.goto('/')
  const button = page.getByTestId('sync-now')
  await expect(button).toHaveAttribute('title', /synced 4 min ago/)
  await expect(page.getByRole('link', { name: '1 account needs sign-in' })).toBeVisible()
  await button.click()
  await expect(page.getByRole('status').filter({ hasText: '4 new' })).toBeVisible()
  expect(synced).toBe(1)

  try {
    await page.goto('/settings')
    const toggle = page.getByRole('switch', { name: /Sync in the background/ })
    await expect(toggle).toBeChecked()
    await toggle.uncheck()
    await page.reload()
    await expect(page.getByRole('switch', { name: /Sync in the background/ })).not.toBeChecked()
    await expect(page.getByTestId('sync-now')).toHaveAttribute('title', /background sync is off/)
  } finally {
    await page.request.patch('/api/me/preferences', { data: { autoSync: true } })
  }
})

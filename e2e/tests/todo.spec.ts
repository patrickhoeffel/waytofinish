import { expect, test, type Page } from '@playwright/test'

/**
 * The to-do list: every row a verb, the Workspace finishes the selected item and moves on, and the
 * inbox reads "finished" when the last Read and Reply are done. Threads need mail, which local mode
 * doesn't have, so these tests serve /api/todo from a small in-memory model with handle and undo.
 */
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
type Item = { id: string; verb: string; title: string; group: string; why: string[]; sourceId: string | null; groupKey: string | null; at: string; due: string | null; importance: number; urgency: number; size: null; refs: Record<string, string> }
const thread = (n: number, verb: 'read' | 'reply', title: string, group = 'today'): Item => ({
  id: `thread:${id(n)}`, verb, title, group, why: verb === 'reply' ? ['Dana is waiting 2 days'] : ['Important sender'], sourceId: 'mail:acct', groupKey: 'acct:me',
  at: new Date().toISOString(), due: null, importance: 0.8, urgency: 0.5, size: null, refs: { messageId: id(n) },
})

async function serveTodo(page: Page, items: Item[]) {
  const handled = new Set<string>()
  await page.route(/\/api\/todo\?/, async (route) => {
    const live = items.filter((i) => !handled.has(i.id))
    const groups = ['now', 'today', 'later', 'waiting'].map((key) => ({ key, items: live.filter((i) => i.group === key) }))
    const readLeft = live.filter((i) => i.verb === 'read').length, replyLeft = live.filter((i) => i.verb === 'reply').length
    await route.fulfill({ json: { generatedAt: new Date().toISOString(), groups, board: 'all', boards: [], counts: { all: live.length, unsorted: live.length }, lens: null,
      finished: { inboxFinished: readLeft + replyLeft === 0, readLeft, replyLeft, clearedToday: handled.size, medianWaitTodayMinutes: handled.size ? 95 : null } } })
  })
  await page.route(/\/api\/todo\/items\/[^/]+\/(handle|undo)$/, async (route) => {
    const [, itemId, op] = route.request().url().match(/\/items\/([^/]+)\/(handle|undo)$/)!
    const key = decodeURIComponent(itemId!)
    if (op === 'handle') handled.add(key); else handled.delete(key)
    await route.fulfill({ json: { ok: true } })
  })
  // The threads' conversations, as the Workspace shows them
  await page.route(/\/api\/workspace\/messages\/[0-9a-f-]+\/conversation$/, async (route) => {
    const mid = route.request().url().split('/').at(-2)!
    const it = items.find((i) => i.refs.messageId === mid)
    await route.fulfill({ json: { system: { slug: 'gmail', label: 'me@example.com' }, title: it?.title ?? 'Thread', url: null, replyTo: 'Dana Ruiz', warning: null, documents: [],
      entries: [{ id: mid, from: 'Dana Ruiz <dana@example.com>', at: new Date().toISOString(), body: 'Could you send the deck by Friday?', mine: false }] } })
  })
  return handled
}

test('the center shows only verb rows', async ({ page }) => {
  await page.goto('/')
  const title = `Water the plants ${Date.now()}`
  await page.getByLabel('New commitment').fill(title)
  await page.getByRole('button', { name: 'Add' }).click()
  await expect(page.locator('.todo-row', { hasText: title })).toBeVisible()
  const verbs = await page.locator('.col-tasks .todo-row .verb-tag').allTextContents()
  expect(verbs.length).toBeGreaterThan(0)
  for (const v of verbs) expect(['Read', 'Reply', 'Do', 'Prepare', 'Attend', 'Nudge']).toContain(v)
  // No raw messages or events in the center
  await expect(page.locator('.col-tasks .message')).toHaveCount(0)
})

test('Done reading clears a Read item, moves to the next, and Undo brings it back', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const items = [thread(1, 'read', 'Read: September reports'), thread(2, 'read', 'Read: Minutes from March'), thread(3, 'reply', 'Reply to Dana: Q3 deck')]
  await serveTodo(page, items)
  await page.goto('/')
  await page.locator('.todo-row', { hasText: 'Read: September reports' }).locator('.todo-main').click()
  await expect(page.locator('.col-workspace')).toContainText('Could you send the deck')
  await page.getByRole('group', { name: 'Finish: Read: September reports' }).getByRole('button', { name: 'Done reading' }).click()
  await expect(page.locator('.todo-row', { hasText: 'Read: September reports' })).toHaveCount(0)
  // The next row is selected, and its actions are ready
  await expect(page.locator('.todo-row.selected')).toContainText('Read: Minutes from March')
  await expect(page.getByRole('group', { name: 'Finish: Read: Minutes from March' })).toBeVisible()
  await page.locator('.undo-toast').getByRole('button', { name: 'Undo' }).click()
  await expect(page.locator('.todo-row', { hasText: 'Read: September reports' })).toBeVisible()
})

test('a meeting that has not started is checked off as Not attending, one that has as Done', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const meeting = (n: number, title: string, startsInMin: number): Item => ({ ...thread(n, 'read', title), id: `meeting:${id(n)}`, verb: 'attend' as never, why: ['Today'],
    at: new Date(Date.now() + startsInMin * 60_000).toISOString(), refs: {} })
  await serveTodo(page, [meeting(20, 'Attend SPA review', 90), meeting(21, 'Attend standup', -10)])
  await page.goto('/')
  await expect(page.getByRole('button', { name: 'Done: Attend standup' })).toBeVisible()
  await page.getByRole('button', { name: 'Not attending: Attend SPA review' }).click()
  await expect(page.locator('.todo-row', { hasText: 'Attend SPA review' })).toHaveCount(0)
  const toast = page.locator('.undo-toast')
  await expect(toast).toContainText('Not attending')
  await toast.getByRole('button', { name: 'Undo' }).click()
  await expect(page.locator('.todo-row', { hasText: 'Attend SPA review' })).toBeVisible()
})

test('a Reply row can be finished from the row: No reply needed', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await serveTodo(page, [thread(8, 'reply', 'Reply to Sue: meet'), thread(9, 'read', 'Read: Notes')])
  await page.goto('/')
  await page.getByRole('button', { name: 'No reply needed: Reply to Sue: meet' }).click()
  await expect(page.locator('.todo-row', { hasText: 'Reply to Sue: meet' })).toHaveCount(0)
  // Threads don't move by date: no grip
  await expect(page.locator('.todo-row', { hasText: 'Read: Notes' }).getByTestId('todo-grip')).toHaveCount(0)
})

test('No reply needed, and the inbox reads finished when the last Read and Reply are done', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await serveTodo(page, [thread(4, 'reply', 'Reply to Dana: Q3 deck'), thread(5, 'read', 'Read: Board pack')])
  await page.goto('/')
  await expect(page.getByText('Your inbox is finished.')).toHaveCount(0)
  await page.locator('.todo-row', { hasText: 'Reply to Dana' }).locator('.todo-main').click()
  const bar = page.getByRole('group', { name: 'Finish: Reply to Dana: Q3 deck' })
  await expect(bar).toContainText('Send above when ready')
  await bar.getByRole('button', { name: 'No reply needed' }).click()
  await expect(page.locator('.todo-row', { hasText: 'Reply to Dana' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Done reading: Read: Board pack' }).click()
  const done = page.getByRole('status').filter({ hasText: 'Your inbox is finished. Every reply is sent. Now you can relax.' })
  await expect(done).toBeVisible()
  await expect(done).toContainText('Cleared 2 today · median wait 2h')
})

test('picking a source narrows the list, with a chip to clear it', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await serveTodo(page, [thread(6, 'read', 'Read: From the board'), thread(7, 'reply', 'Reply to Sam: lunch')])
  const msg = (n: number, title: string) => ({ id: id(n), title, from: 'Someone <s@example.com>', snippet: '', observedAt: new Date().toISOString(), url: null, system: { slug: 'gmail', label: 'me@example.com' }, taskIds: [] })
  await page.route(/\/api\/workspace\/sources\?/, (route) => route.fulfill({ json: [
    { key: 'board', label: 'Board mail', sublabel: null, slug: 'gmail', account: 'me@example.com', parent: null, messages: [msg(6, 'From the board')], taskIds: [] },
    { key: 'other', label: 'Other mail', sublabel: null, slug: 'gmail', account: 'me@example.com', parent: null, messages: [msg(7, 'lunch')], taskIds: [] },
  ] }))
  await page.goto('/')
  await page.locator('.col-sources').getByRole('button', { name: 'Board mail', exact: true }).click()
  await expect(page.locator('.col-tasks .chip')).toContainText('Board mail')
  await expect(page.locator('.todo-row', { hasText: 'Read: From the board' })).toBeVisible()
  await expect(page.locator('.todo-row', { hasText: 'Reply to Sam' })).toHaveCount(0)
  await page.getByRole('button', { name: /^Clear filter .*Board mail/ }).click()
  await expect(page.locator('.todo-row', { hasText: 'Reply to Sam' })).toBeVisible()
})

test('a Taskboard narrows the list to its items', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const stamp = Date.now()
  const proj = await (await page.request.post('/api/projects', { data: { name: `School ${stamp}` } })).json() as { id: string }
  const inBoard = await (await page.request.post('/api/commitments', { data: { title: `Sign the form ${stamp}`, priority: 0 } })).json() as { id: string }
  await page.request.post('/api/commitments', { data: { title: `Fix the gutter ${stamp}`, priority: 0 } })
  await page.request.patch(`/api/commitments/${inBoard.id}`, { data: { projectId: proj.id } })
  const rules = { include: { sourceIds: [], tagIds: [], projectIds: [proj.id], personIds: [] }, exclude: { sourceIds: [], tagIds: [], projectIds: [], personIds: [] } }
  await page.request.post('/api/taskboards', { data: { name: `PTA ${stamp}`, rules } })
  await page.goto('/')
  await expect(page.locator('.todo-row', { hasText: `Fix the gutter ${stamp}` })).toBeVisible()
  await page.getByRole('button', { name: /^Taskboard:/ }).click()
  await page.getByRole('menuitemradio', { name: new RegExp(`PTA ${stamp}`) }).click()
  await expect(page.locator('.todo-row', { hasText: `Sign the form ${stamp}` })).toBeVisible()
  await expect(page.locator('.todo-row', { hasText: `Fix the gutter ${stamp}` })).toHaveCount(0)
  await page.getByRole('button', { name: /^Taskboard:/ }).click()
  await page.getByRole('menuitemradio', { name: /^All/ }).click()
  await expect(page.locator('.todo-row', { hasText: `Fix the gutter ${stamp}` })).toBeVisible()
})

test('phone: tabs, the Workspace for the item, and back to the list after Done', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 })
  await page.goto('/')
  const title = `Phone task ${Date.now()}`
  await page.getByLabel('New commitment').fill(title)
  await page.getByRole('button', { name: 'Add' }).click()
  await page.locator('.todo-row', { hasText: title }).locator('.todo-main').click()
  await expect(page.getByRole('tab', { name: 'Workspace' })).toHaveAttribute('aria-selected', 'true')
  await page.getByRole('group', { name: `Finish: ${title}` }).getByRole('button', { name: 'Done' }).click()
  await expect(page.getByRole('tab', { name: 'To do' })).toHaveAttribute('aria-selected', 'true')
  await expect(page.locator('.todo-row', { hasText: title })).toHaveCount(0)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
})

test('every task has Done (suggested and overdue too), and tasks are editable in the Workspace', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')
  // A real task (unmocked): add it, open it in the Workspace, edit it there
  const title = `Prep notes ${Date.now()}`
  await page.getByLabel('New commitment').fill(title)
  await page.getByRole('button', { name: 'Add' }).click()
  const row = page.locator('.todo-row', { hasText: title })
  await expect(row.getByRole('button', { name: new RegExp(`^Done: ${title}`) })).toBeVisible()
  await row.locator('.todo-main').click()
  const ws = page.locator('.card.target')
  await expect(ws).toContainText(title)
  await ws.getByRole('button', { name: `Edit ${title}` }).click()
  await ws.getByLabel('Title').fill(`${title} v2`)
  await ws.getByLabel('Title').press('Enter')
  await expect(ws.locator('.strong').first()).toHaveText(`${title} v2`)
  await expect(page.locator('.todo-row', { hasText: `${title} v2` })).toBeVisible()
  // Finish it from its row
  await page.locator('.todo-row', { hasText: `${title} v2` }).getByRole('button', { name: /^Done:/ }).click()
  await expect(page.locator('.todo-row', { hasText: `${title} v2` })).toHaveCount(0)
})

test('a meeting’s prep and follow-ups can be finished and edited right where they are listed', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')
  // Two real tasks: the meeting and its prep (the meeting context itself is mocked)
  const make = async (title: string) => (await (await page.request.post('/api/commitments', { data: { title, priority: 0 } })).json()) as { id: string; title: string }
  // One stamp, and a prep title that doesn't contain the meeting's, so each row is found exactly
  const stamp = Date.now()
  const meeting = await make(`Founder Sync ${stamp}`)
  const prep = await make(`Bring the board deck ${stamp}`)
  const now = new Date()
  const iso = (min: number) => new Date(now.getTime() + min * 60_000).toISOString()
  const view = (t: { id: string; title: string }, o: Record<string, unknown> = {}) => ({ id: t.id, title: t.title, summary: null, status: 'open', dueAt: iso(60), startsAt: null, endsAt: null, isAllDay: false, priority: 0, updatedAt: iso(0), ...o })
  await page.route(new RegExp(`/api/workspace/tasks/${meeting.id}$`), (route) => route.fulfill({ json: {
    task: view(meeting, { kind: 'meeting' }), direction: null, messages: [], owedTo: null, waitingOn: null, project: null, evidence: null, materials: [], relatedMessages: [],
    meeting: { eventId: '00000000-0000-4000-8000-0000000000aa', taskId: meeting.id, title: meeting.title, start: iso(90), end: iso(120), location: null, url: null, meetUrl: null, attendees: 4, response: 'accepted', calendar: 'Work', cancelled: false },
    prep: [view(prep, { kind: 'prep' })], followups: [],
  } }))
  await page.reload()
  await page.getByLabel('Filter to-do list').fill(meeting.title)
  await page.locator('.todo-row', { hasText: meeting.title }).locator('.todo-main').click()
  const card = page.locator('.meeting-card')
  await expect(card).toContainText(prep.title)
  // Edit it in place
  await card.getByRole('button', { name: `Edit ${prep.title}` }).click()
  const patched = page.waitForRequest((r) => r.url().endsWith(`/api/commitments/${prep.id}`) && r.method() === 'PATCH')
  await card.getByLabel('Title').fill(`${prep.title} v2`)
  await card.getByLabel('Title').press('Enter')
  expect(JSON.parse((await patched).postData() ?? '{}')).toMatchObject({ title: `${prep.title} v2` })
  // And finish it from its row
  const done = page.waitForRequest((r) => r.url().endsWith(`/api/commitments/${prep.id}`) && r.method() === 'PATCH')
  await card.getByRole('button', { name: new RegExp(`^Done: ${prep.title}`) }).click()
  expect(JSON.parse((await done).postData() ?? '{}')).toMatchObject({ status: 'done' })
})

test('an undated task gets a due date in one click from its row, and leaves Later', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')
  const title = `Undated ${Date.now()}`
  await page.getByLabel('New commitment').fill(title)
  await page.getByRole('button', { name: 'Add' }).click()
  const later = page.locator('.todo-group.later')
  await expect(later.locator('.todo-row', { hasText: title })).toBeVisible()
  await expect(page.locator('.todo-head', { hasText: 'Later' })).toContainText('no date')
  await later.getByRole('button', { name: `Set a due date for ${title}` }).click()
  const menu = page.getByRole('group', { name: `Due date for ${title}` })
  // Before noon "COB today", after noon "COB tomorrow"; "COB Friday" always
  await expect(menu.getByRole('button', { name: /^COB (today|tomorrow)/ })).toBeVisible()
  await menu.getByRole('button', { name: /^COB Friday/ }).click()
  await expect(later.locator('.todo-row', { hasText: title })).toHaveCount(0)
  const row = page.locator('.todo-row', { hasText: title })
  await expect(row).toContainText('5:00 PM')
  // Dated tasks no longer offer the quick button
  await expect(row.getByRole('button', { name: `Set a due date for ${title}` })).toHaveCount(0)
})

test('picking a date in the quick due menu saves it at 5 PM without a Save button', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')
  const title = `Pick a date ${Date.now()}`
  await page.getByLabel('New commitment').fill(title)
  await page.getByRole('button', { name: 'Add' }).click()
  await page.locator('.todo-row', { hasText: title }).getByRole('button', { name: `Set a due date for ${title}` }).click()
  const d = new Date(Date.now() + 20 * 86_400_000)
  const ymd = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  await page.getByRole('group', { name: `Due date for ${title}` }).getByLabel('Pick a date', { exact: true }).fill(ymd)
  const upcoming = page.locator('.todo-group.upcoming')
  await expect(upcoming.locator('.todo-row', { hasText: title })).toContainText('5:00 PM')
})

test.describe('drag to reschedule', () => {
  const add = async (page: import('@playwright/test').Page, title: string, dueAt?: string) => {
    await page.request.post('/api/commitments', { data: { title, priority: 0, ...(dueAt ? { dueAt } : {}) } })
  }

  /**
   * Drag with the browser's own drag events: dragstart on the row's grip (the bar of places appears),
   * then dragover and drop on a target. A real mouse drag is covered separately below.
   */
  const drag = async (page: import('@playwright/test').Page, from: import('@playwright/test').Locator, to: string | import('@playwright/test').Locator) => {
    const dt = await page.evaluateHandle(() => new DataTransfer())
    const grip = from.getByTestId('todo-grip')
    await grip.dispatchEvent('dragstart', { dataTransfer: dt })
    const target = typeof to === 'string' ? page.locator(to) : to
    await target.waitFor()
    await target.dispatchEvent('dragenter', { dataTransfer: dt })
    await target.dispatchEvent('dragover', { dataTransfer: dt })
    await target.dispatchEvent('drop', { dataTransfer: dt })
    await grip.dispatchEvent('dragend', { dataTransfer: dt }).catch(() => {})
  }

  test('dragging a task onto a group gives it that group’s date, with Undo', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1200 })
    await page.goto('/')
    const stamp = Date.now()
    const inTwoDays = new Date(Date.now() + 2 * 86_400_000)
    inTwoDays.setHours(10, 0, 0, 0)
    await add(page, `Move me ${stamp}`, inTwoDays.toISOString())
    await add(page, `Undated ${stamp}`)
    await page.reload()
    // Narrow the list to these two; every drop target still appears once a drag starts
    await page.getByLabel('Filter to-do list').fill(String(stamp))
    const row = (t: string) => page.locator('.todo-row', { hasText: t })

    // A dated task to Tomorrow keeps its time of day
    await drag(page, row(`Move me ${stamp}`), '.drop-target[data-drop=tomorrow]')
    await expect(page.locator('.todo-group.tomorrow .todo-row', { hasText: `Move me ${stamp}` })).toContainText('tomorrow 10:00 AM')
    const toast = page.getByRole('status').filter({ hasText: 'Moved to Tomorrow' })
    await expect(toast).toBeVisible()
    // Undo puts it back
    await toast.getByRole('button', { name: 'Undo' }).click()
    await expect(page.locator('.todo-group.tomorrow .todo-row', { hasText: `Move me ${stamp}` })).toHaveCount(0)

    // An undated task onto the week group: 5 PM Friday of that window
    await drag(page, row(`Undated ${stamp}`), '.drop-target[data-drop=week]')
    await expect(page.locator('.todo-group.week .todo-row', { hasText: `Undated ${stamp}` })).toContainText(/Fri.*5:00 PM/)
    // Dropped on a group in the list itself: the one "Move me" is in
    const its = page.locator('.todo-group', { has: row(`Move me ${stamp}`) })
    await drag(page, row(`Undated ${stamp}`), its)
    await expect(its.locator('.todo-row', { hasText: `Undated ${stamp}` })).toBeVisible()
    // And back to Later clears the date
    await drag(page, row(`Undated ${stamp}`), '.drop-target[data-drop=later]')
    await expect(page.locator('.todo-group.later .todo-row', { hasText: `Undated ${stamp}` })).toBeVisible()
  })

  test('a real mouse drag by the grip works, and works again', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1200 })
    await page.goto('/')
    const stamp = Date.now()
    await add(page, `Mouse ${stamp}`)
    await page.reload()
    await page.getByLabel('Filter to-do list').fill(String(stamp))
    const row = page.locator('.todo-row', { hasText: `Mouse ${stamp}` })
    // Only movable rows have a grip
    await expect(row.getByTestId('todo-grip')).toBeVisible()
    for (const [to, group] of [['tomorrow', 'tomorrow'], ['later', 'later'], ['today', 'today']] as const) {
      const grip = row.getByTestId('todo-grip')
      const box = (await grip.boundingBox())!
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
      await page.mouse.down()
      await page.mouse.move(box.x + 20, box.y + 20, { steps: 4 })
      const target = page.locator(`.drop-target[data-drop=${to}]`)
      await target.waitFor()
      const t = (await target.boundingBox())!
      await page.mouse.move(t.x + t.width / 2, t.y + t.height / 2, { steps: 6 })
      await page.mouse.up()
      await expect(page.locator(`.todo-group.${group} .todo-row`, { hasText: `Mouse ${stamp}` })).toBeVisible()
      await expect(page.locator('.drop-bar')).toHaveCount(0)
    }
  })

  test('T moves the selected task to tomorrow, W a week later', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1000 })
    await page.goto('/')
    const title = `Keys ${Date.now()}`
    await add(page, title)
    await page.reload()
    await page.locator('.todo-row', { hasText: title }).locator('.todo-main').click()
    await page.locator('.panel-body.todo').focus()
    await page.keyboard.press('t')
    await expect(page.locator('.todo-group.tomorrow .todo-row', { hasText: title })).toContainText('5:00 PM')
    await page.locator('.todo-row', { hasText: title }).locator('.todo-main').click()
    await page.locator('.panel-body.todo').focus()
    await page.keyboard.press('w')
    await expect(page.getByRole('status').filter({ hasText: 'Moved to a week later' })).toBeVisible()
    await expect(page.locator('.todo-group.tomorrow .todo-row', { hasText: title })).toHaveCount(0)
  })
})

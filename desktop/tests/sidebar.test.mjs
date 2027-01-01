import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'
import { launch, until } from './harness.mjs'

const EXTRA = 11
const MOST_FLYOUT_PX = 460

let t
let page
const queue = () => page.locator('aside[aria-label=Agents]')
const fly = () => page.getByRole('region', { name: 'Agents: Needs you' })
const box = locator => locator.evaluate(el => el.getBoundingClientRect().toJSON())
const expand = () => page.getByRole('button', { name: 'Expand sidebar' })
const collapse = () => page.getByRole('button', { name: 'Collapse sidebar' })

async function scrolls(list) {
  await list.hover()
  await page.mouse.wheel(0, 3000)
  await until('the list to scroll', () => list.evaluate(el => el.scrollTop > 0))
}

async function resize(width, height) {
  await t.app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [width, height])
  await until(`a ${width}×${height} window`, () => page.evaluate(([w, h]) => innerWidth === w && innerHeight === h, [width, height]))
}

before(async () => {
  t = await launch()
  page = t.page
  await t.app.evaluate(({ BrowserWindow, ipcMain }, extra) => {
    const more = s => {
      globalThis.lastSnapshot = s
      if (globalThis.hidesAgents) return { ...s, agents: [] }
      const a = s.agents?.find(x => x.id === 's-perm')
      if (!a) return s
      const added = Array.from({ length: globalThis.extraAgents ?? extra }, (_, i) => ({ ...a, id: `s-more-${i}`, title: `waiting-${i}`, cmd: `Allow Bash(npm run a-long-command-that-does-not-fit-in-the-sidebar -- --part ${i})?` }))
      return { ...s, agents: [...s.agents, ...added], counts: { ...s.counts, needs: s.counts.needs + added.length } }
    }
    const { webContents } = BrowserWindow.getAllWindows()[0]
    const send = webContents.send.bind(webContents)
    webContents.send = (channel, e, ...rest) => send(channel, channel === 'api:event' && e?.type === 'snapshot' ? { ...e, data: more(e.data) } : e, ...rest)
    const real = ipcMain._invokeHandlers.get('api:call')
    ipcMain._invokeHandlers.set('api:call', async (e, method, path, ...rest) => {
      const reply = await real(e, method, path, ...rest)
      return path === '/v1/snapshot' && reply.status === 200 ? { ...reply, body: more(reply.body) } : reply
    })
  }, EXTRA)
  await page.reload()
  await page.getByTestId('connection').filter({ hasText: 'live' }).waitFor()
})

after(() => t?.close())

beforeEach(async () => {
  await t.escape()
})

test('the stop button on an agent sits in the middle of its row', async () => {
  await t.nav('board')
  const row = queue().locator('.x-row:has([data-agent=s-work])')
  await row.hover()
  const [r, b] = [await box(row), await box(row.locator('button.row-x'))]
  assert.equal(b.y + b.height / 2, r.y + r.height / 2)
})

test('the sidebar shows five agents that need you, and the rest on request', async () => {
  await t.nav('board')
  const rows = queue().locator('[data-group=needs] [data-agent]')
  await until('the agents', async () => (await rows.count()) === 5)
  const asked = page.locator('.lanes [data-agent=s-more-0] .quote > span')
  assert.equal(await asked.evaluate(el => Math.round(el.clientHeight / Number.parseFloat(getComputedStyle(el).lineHeight))), 3, 'a long question is cut to three lines')
  await t.shot('sidebar-many')
  await queue().getByRole('button', { name: 'Show 7 more' }).click()
  assert.equal(await rows.count(), 1 + EXTRA)
  await scrolls(queue())
  await t.shot('sidebar-many-open')
  await queue().getByRole('button', { name: 'Show fewer' }).click()
  assert.equal(await rows.count(), 5)
})

test('every page’s name fits inside its tile', async () => {
  const over = await page.locator('.nav .item').evaluateAll(tiles => tiles.filter(tile => tile.querySelector('.item-name').getBoundingClientRect().width > tile.getBoundingClientRect().width - 2).map(tile => tile.dataset.screen))
  assert.deepEqual(over, [])
})

test('folded, a state’s count opens its agents in a list that stops growing and scrolls', async () => {
  await t.nav('hub')
  await collapse().click()
  await page.getByRole('button', { name: 'Needs you: 12' }).click()
  await fly().waitFor()
  assert.equal(await fly().locator('[data-agent]').count(), 1 + EXTRA)
  const { height } = await box(fly())
  assert.ok(height <= MOST_FLYOUT_PX, `the list is ${height}px high`)
  await t.shot('sidebar-fly')
  const heading = await box(fly().getByRole('heading'))
  await scrolls(fly().locator('.queue-fly-list'))
  await t.shot('sidebar-fly-scrolled')
  assert.deepEqual(await box(fly().getByRole('heading')), heading, 'the heading moved with the list')
  assert.ok((await box(fly().locator('.queue-fly-list'))).top >= heading.bottom, 'the scrollbar runs beside the heading')
  await page.keyboard.press('Escape')
  await fly().waitFor({ state: 'detached' })
  await page.getByRole('button', { name: 'Needs you: 12' }).click()
  await fly().locator('[data-agent=s-perm]').click()
  await page.getByTestId('session-title').filter({ hasText: 'flaky-test' }).waitFor()
  await fly().waitFor({ state: 'detached' })
})

test('a filter stays while the sidebar is folded, and the counts beside it stay whole', async () => {
  await expand().click()
  await queue().getByRole('button', { name: 'Find agents' }).click()
  const find = page.getByLabel('Find an agent')
  await find.fill('parser')
  await until('only the match', async () => (await queue().locator('[data-lane]').count()) === 1)
  await collapse().click()
  await page.getByRole('button', { name: 'Needs you: 12' }).waitFor()
  await expand().click()
  assert.equal(await find.inputValue(), 'parser')
  assert.equal(await queue().locator('[data-lane]').getAttribute('data-agent'), 's-work')
  await queue().getByRole('button', { name: 'Find agents' }).click()
})

test('the sidebar stays folded after a reload, and open again after it was opened', async () => {
  await collapse().click()
  await page.reload()
  await expand().waitFor()
  await expand().click()
  await page.reload()
  await collapse().waitFor()
})

async function withAgents(extra) {
  await t.app.evaluate((_, n) => {
    globalThis.extraAgents = n
  }, extra)
  await page.reload()
  await page.getByTestId('connection').filter({ hasText: 'live' }).waitFor()
}

test('past 99, every count of the same agents reads 99+', async () => {
  const counts = () => [page.locator('.nav [data-screen=board] .nav-count'), queue().locator('[data-group=needs] .pill'), page.locator('.lanes section[aria-label="Needs you"] h2 .pill'), page.locator('.toggle-pill[data-tone=warn]')]
  const read = () => Promise.all(counts().map(async c => /^[\d+]+/.exec((await c.innerText()).trim())?.[0]))
  await t.nav('board')
  try {
    await withAgents(98)
    await until('99 agents', async () => (await read()).every(n => n === '99'))
    await withAgents(99)
    await until('the counts to stop', async () => (await read()).every(n => n === '99+'))
    await queue().getByRole('button', { name: 'Show 95 more' }).waitFor()
    await page.getByRole('button', { name: '100 need you' }).waitFor()
    await t.shot('sidebar-99')
    await collapse().click()
    const badge = page.locator('.nav [data-screen=board] .nav-count')
    const folded = [await page.getByRole('button', { name: 'Needs you: 100' }).innerText(), await badge.innerText()]
    const [count, nav] = [await box(badge), await box(page.locator('nav[aria-label=Dominus]'))]
    await expand().click()
    assert.deepEqual(folded, ['99+', '99+'])
    assert.ok(count.right <= nav.right, `the badge ends at ${count.right}px, past the folded sidebar’s edge at ${nav.right}px`)
    await t.nav('hub')
    await page.locator('.hub-counts').getByText('99+ need you', { exact: true }).waitFor()
    await t.nav('board')
  } finally {
    await withAgents(EXTRA)
  }
})

const pages = () => page.locator('nav[aria-label=Dominus] .nav-pages').first()
const morePages = () => page.getByRole('region', { name: 'More pages' })
const editPages = () => pages().getByRole('button', { name: 'Edit pages' })
const doneEditing = () => pages().getByRole('button', { name: 'Done editing pages' })

test('Hub and Sessions start under More pages, and stay in the sidebar once added', async () => {
  try {
    await t.defaultPages()
    await editPages().waitFor()
    const shown = () => pages().locator('[data-screen]').evaluateAll(all => all.map(el => el.dataset.screen))
    const usual = ['board', 'logs', 'monitors', 'approvals', 'tickets', 'todo', 'diagrams', 'automations', 'settings']
    assert.deepEqual(await shown(), usual)
    await t.shot('sidebar-default')
    await editPages().click()
    assert.deepEqual(await morePages().getByRole('button').evaluateAll(all => all.map(el => el.getAttribute('aria-label'))), ['Add Hub', 'Add Sessions'])
    await t.shot('sidebar-edit-default')
    await morePages().getByRole('button', { name: 'Add Hub' }).click()
    await morePages().getByRole('button', { name: 'Add Sessions' }).click()
    await doneEditing().click()
    await page.reload()
    await editPages().waitFor()
    assert.deepEqual(await shown(), ['hub', 'board', 'session', ...usual.slice(1)])
  } finally {
    await t.allPages()
  }
})

test('a page can be removed from the sidebar and added back, and stays removed after a reload', async () => {
  try {
    await t.nav('board')
    await editPages().click()
    await morePages().getByText('Click a page to remove it from the sidebar.').waitFor()
    await t.shot('sidebar-edit')
    await pages().getByRole('button', { name: 'Remove Diagrams' }).click()
    await pages().getByRole('button', { name: 'Remove Board' }).click()
    await page.getByRole('main', { name: 'Board' }).waitFor()
    assert.equal(await morePages().getByRole('button').count(), 2)
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), 'Add Board', 'the focus follows the page')
    assert.equal(await pages().getByRole('button', { name: 'Settings' }).isDisabled(), true)
    await t.shot('sidebar-edit-removed')
    await doneEditing().click()
    await morePages().waitFor({ state: 'detached' })
    await page.reload()
    await editPages().waitFor()
    assert.equal(await pages().locator('[data-screen=board], [data-screen=diagrams]').count(), 0)
    await page.keyboard.press('Control+k')
    await page.getByRole('dialog', { name: 'Search or run' }).waitFor()
    await page.keyboard.type('diagrams')
    await page.getByRole('dialog').getByText('Diagrams', { exact: true }).click()
    await page.getByTestId('titlebar').getByRole('heading', { name: 'Diagrams' }).waitFor()
    await editPages().click()
    await morePages().getByRole('button', { name: 'Add Diagrams' }).click()
    await morePages().getByRole('button', { name: 'Add Board' }).click()
    await page.keyboard.press('Escape')
    await morePages().waitFor({ state: 'detached' })
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), 'Edit pages', 'the focus was lost with the editing')
    await t.nav('board')
  } finally {
    await t.allPages()
  }
})

test('agents that arrive while the pages are edited leave the editing open', async () => {
  await t.app.evaluate(() => void (globalThis.hidesAgents = true))
  try {
    await page.reload()
    await page.getByTestId('connection').filter({ hasText: 'live' }).waitFor()
    await t.nav('session')
    await editPages().click()
    await morePages().waitFor()
    assert.equal(await page.getByTestId('session-title').count(), 0)
    await t.app.evaluate(({ BrowserWindow }) => {
      globalThis.hidesAgents = false
      BrowserWindow.getAllWindows()[0].webContents.send('api:event', { type: 'snapshot', data: globalThis.lastSnapshot })
    })
    await queue().locator('.agent-row.sel').waitFor()
    await t.settled()
    assert.equal(await morePages().count(), 1, 'the editing ended')
  } finally {
    await t.app.evaluate(() => void (globalThis.hidesAgents = false))
    await t.allPages()
  }
})

test('Ctrl K finds every page', async () => {
  const rows = { Hub: 'Hub', Board: 'Board', Sessions: 'Sessions', Logs: /^Logs Stream a service/, Monitors: 'Monitors', Approvals: /^Approvals \d+ waiting/, Tickets: 'Tickets', Todo: 'Todo', Diagrams: 'Diagrams', Automations: /^Automations What happens/, Settings: 'Settings' }
  await t.nav('board')
  await page.keyboard.press('Control+k')
  const find = page.getByRole('textbox', { name: 'Search or run' })
  for (const [typed, name] of Object.entries(rows)) {
    // ast-grep-ignore: await-in-loop
    await find.fill(typed)
    // ast-grep-ignore: await-in-loop
    await page.getByRole('option', { name, exact: true }).waitFor()
  }
})

test('folded, editing the pages opens the sidebar, and folding it stops the editing', async () => {
  await collapse().click()
  await editPages().click()
  await morePages().waitFor()
  await collapse().click()
  await expand().waitFor()
  await editPages().waitFor()
  assert.equal(await morePages().count(), 0, 'still editing in the folded strip')
  await expand().click()
  await editPages().waitFor()
  assert.equal(await morePages().count(), 0)
})

test('a dialog a page opens covers the sidebar and the title bar', async () => {
  await t.nav('todo')
  await page.getByRole('button', { name: 'Add by hand' }).click()
  await page.getByRole('dialog', { name: 'Add a todo' }).waitFor()
  const over = await page.evaluate(() =>
    ['.queue > header', '.queue .side-group-head', '.titlebar > h1', '[data-screen=hub]'].map(s => {
      const r = document.querySelector(s).getBoundingClientRect()
      return document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.className
    }),
  )
  assert.deepEqual(over, ['scrim', 'scrim', 'scrim', 'scrim'])
})

test('in a narrow window it starts folded, opens over the page, and folds again when you go somewhere', async () => {
  await t.nav('board')
  await resize(960, 540)
  try {
    await expand().waitFor()
    await editPages().click()
    await morePages().waitFor()
    await queue().waitFor()
    await page.keyboard.press('Escape')
    await queue().waitFor({ state: 'detached' })
    assert.equal(await morePages().count(), 0)
    const main = page.getByRole('main', { name: 'Board' })
    const { left } = await box(main)
    await expand().click()
    await queue().waitFor()
    assert.equal((await box(main)).left, left, 'opening it moved the page')
    await t.shot('sidebar-covers')
    await page.keyboard.press('Escape')
    await queue().waitFor({ state: 'detached' })
    await expand().click()
    await t.nav('todo')
    await page.getByRole('main', { name: 'Todo' }).waitFor()
    await queue().waitFor({ state: 'detached' })
    await expand().click()
    await page.getByRole('main', { name: 'Todo' }).click({ position: { x: 700, y: 400 } })
    await queue().waitFor({ state: 'detached' })
  } finally {
    await resize(1440, 900)
  }
  await collapse().waitFor()
})

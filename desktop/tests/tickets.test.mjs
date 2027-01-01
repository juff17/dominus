import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { after, before, beforeEach, test } from 'node:test'
import { launch, until } from './harness.mjs'
import { QA_URL } from '../../tests/fixtures/names.ts'

let w
let page
let nav
let t

before(async () => {
  t = await launch()
  ;({ w, page, nav } = t)
})

after(async () => {
  await t?.close()
})

beforeEach(async () => {
  await t.escape()
})

test('a ticket’s Start reviewer button starts the review in one click, with no note field', async () => {
  await nav('tickets')
  await page.locator('[data-ticket=ENG-2]').click()
  const drawer = page.locator('aside[aria-label=ENG-2]')
  await drawer.waitFor()
  assert.equal(await drawer.getByRole('textbox').count(), 0)
  assert.equal(await drawer.getByRole('button', { name: 'Start worker', exact: true }).evaluate(b => b.classList.contains('b-main')), true)
  const before = w.calls('claude-calls').length
  await drawer.getByRole('button', { name: 'Start reviewer', exact: true }).click()
  const review = await until('the review', async () => w.calls('claude-calls').slice(before).find(c => c.args[0] === '--session-id'))
  assert.match(review.args.at(-1), /^https?:\S+ENG-2 --fix\n/, 'it reviews and tests')
  assert.match(readFileSync(review.args[review.args.indexOf('--append-system-prompt-file') + 1], 'utf8'), /load the dominus:check skill/)
  assert.doesNotMatch(review.args.at(-1), /Context from the user/)
  const card = page.locator('main[aria-label=Tickets] [data-ticket=ENG-2]')
  await card.locator('[data-status-line]').getByText('Reviewer').waitFor()
  assert.equal(await card.getByTitle(/^Parent: /).count(), 1, 'the parent stays once an agent is on it')
})

test('a ticket’s sheet shows its text, checkboxes, links, comments and facts from Jira', async () => {
  await nav('tickets')
  await page.locator('[data-ticket=ENG-1]').click()
  const sheet = page.locator('aside[aria-label=ENG-1]')
  const text = sheet.getByRole('article', { name: 'Description' })
  await text.waitFor()
  assert.match(await text.innerText(), /As a partner.*Acceptance Criteria/s)
  assert.deepEqual(await text.getByRole('img').evaluateAll(all => all.map(x => x.getAttribute('aria-label'))), ['Not done', 'Done'])
  assert.match(await sheet.getByRole('region', { name: 'Linked' }).innerText(), /blocks\s+ENG-4/)
  assert.match(await sheet.getByRole('region', { name: 'Comments' }).innerText(), /Sam Lee.*limit per tenant/s)
  const facts = await sheet.getByRole('region', { name: 'Facts' }).innerText()
  assert.match(facts, /Assignee\s+Unassigned\s+Reviewers\s+Sam Lee, Kit Moss\s+Software engineer\s+Robin Vale\s+Reporter\s+Sam Lee/)
  assert.match(facts, /Design\s+https:\/\/design\.example\.com\/exports\s+Due date\s.*2027\s+Product area\s+Partners \/ Exports/)
  assert.doesNotMatch(facts, /Rank|Story points|QA owner|Rollout notes/)
  assert.match(await sheet.getByRole('region', { name: 'Rollout notes' }).innerText(), /one partner first/)
  await t.shot('ticket-sheet')
  await t.app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('open:url')
    ipcMain.handle('open:url', (_e, url) => {
      globalThis.openedUrl = url
      return ''
    })
  })
  await sheet.getByRole('button', { name: 'https://design.example.com/exports' }).click()
  await until('the link opened', async () => (await t.app.evaluate(() => globalThis.openedUrl)) === 'https://design.example.com/exports')
  await page.keyboard.press('Escape')
  await sheet.waitFor({ state: 'detached' })
  await page.locator('[data-ticket=ENG-2]').click()
  const unread = page.locator('aside[aria-label=ENG-2]')
  await unread.getByText(/Couldn’t read the ticket’s text/).waitFor()
  assert.match(await unread.getByRole('region', { name: 'Facts' }).innerText(), /Assignee\s+Me\b/)
})

const says = text => ({ type: 'paragraph', content: [{ type: 'text', text }] })
const tableRow = (type, ...cells) => ({ type: 'tableRow', content: cells.map(text => ({ type, content: [says(text)] })) })
const WIDE_COMMENT = [
  says('https://docs.example.com/plugins/reference/a-page-with-a-very-long-name-that-never-breaks-on-its-own.md'),
  {
    type: 'table',
    content: [
      tableRow('tableHeader', 'Part', 'First agent', 'Second agent', 'Third agent', 'Fourth agent'),
      tableRow('tableCell', 'Global instructions', '~/.first/INSTRUCTIONS.md', '~/.second/INSTRUCTIONS.md', 'User rules in Customize', '~/.fourth/INSTRUCTIONS.md'),
      tableRow('tableCell', 'Hooks', 'Matches', 'Ported: PermissionRequest hook plus command rules', 'Ported: beforeShellExecution', 'Ported: PreToolUse, own output format'),
      tableRow('tableCell', 'Install', 'plugin install', 'plugin add', 'Copy to ~/.third/plugins/local, or a team marketplace', 'plugin install'),
    ],
  },
]

const LONG_LINK = { type: { inward: 'is blocked by', outward: 'blocks' }, inwardIssue: { key: 'ENG-1', fields: { summary: 'Add rate limits to the export API', status: { name: 'Waiting for the partner to answer', statusCategory: { key: 'indeterminate' } }, issuetype: { name: 'Story' } } } }

test('a ticket with a wide table and a long link fits its panel, with nothing to scroll sideways', async () => {
  const comment = { id: '1', author: { displayName: 'Sam Lee' }, created: '2026-11-21T09:00:00.000+0000', body: { type: 'doc', version: 1, content: WIDE_COMMENT } }
  w.jiraSaid.set('/issue/ENG-4/comment', { body: { total: 1, comments: [comment] } })
  w.jiraSaid.set('/issue/ENG-4?', { body: { key: 'ENG-4', fields: { description: null, components: [], labels: [], issuelinks: [LONG_LINK] } } })
  const size = await page.evaluate(() => [innerWidth, innerHeight])
  const resize = async to => {
    await t.app.evaluate(({ BrowserWindow }, [width, height]) => BrowserWindow.getAllWindows()[0].setContentSize(width, height), to)
    await until(`a ${to[0]}px window`, async () => (await page.evaluate(() => innerWidth)) === to[0])
  }
  const sheet = page.locator('aside[aria-label=ENG-4]')
  const table = sheet.getByRole('article', { name: 'Comment by Sam Lee' }).getByRole('table')
  const fitsAt = async width => {
    await resize([width, 900])
    const sideways = await sheet.evaluate(el => [el, ...el.querySelectorAll('.ticket-cols, .ticket-text, .ticket-side, table')].filter(x => x.scrollWidth > x.clientWidth).map(x => `${x.className || x.tagName} ${x.scrollWidth}px in ${x.clientWidth}px`))
    assert.deepEqual(sideways, [], `at ${width}px`)
    const narrowest = await table.evaluate(el => Math.min(...[...el.querySelectorAll('th, td')].map(x => x.getBoundingClientRect().width)))
    assert.ok(narrowest >= 52, `a column is ${narrowest}px wide at ${width}px`)
    await t.shot(`ticket-wide-table-${width}`)
  }
  try {
    await nav('tickets')
    await page.locator('[data-ticket=ENG-4]').click()
    await table.waitFor()
    await fitsAt(1440)
    await fitsAt(960)
  } finally {
    await resize(size)
  }
})

test('a ticket shows Jira’s icon for its type and priority, and the word when an icon won’t load', async () => {
  await nav('tickets')
  const icons = key => page.locator(`main[aria-label=Tickets] [data-ticket=${key}] img`)
  await icons('ENG-4').nth(1).waitFor()
  assert.deepEqual(await icons('ENG-4').evaluateAll(all => all.map(x => [x.alt, x.naturalWidth])), [['bug', 16], ['', 16]])
  assert.equal(await page.locator('main[aria-label=Tickets] [data-ticket=ENG-4]').getByText('bug', { exact: true }).count(), 0)
  assert.equal(await icons('ENG-3').count(), 1)
  await page.locator('main[aria-label=Tickets] [data-ticket=ENG-3]').getByText('task', { exact: true }).waitFor()
  await page.locator('[data-ticket=ENG-1]').click()
  const sheet = page.locator('aside[aria-label=ENG-1]')
  await sheet.getByRole('region', { name: 'Linked' }).getByRole('img', { name: 'bug' }).waitFor()
  await sheet.getByRole('img', { name: 'story' }).waitFor()
  await sheet.getByRole('region', { name: 'Facts' }).getByTitle('Parent: Partner API').waitFor()
})

test('a ticket card that needs you keeps its orange border on the lifted card', async () => {
  await nav('tickets')
  const card = page.locator('main[aria-label=Tickets] [data-ticket=ENG-4]')
  await card.waitFor()
  const orange = /0\.941\d* 0\.67\d* 0\.31\d*/
  const border = (tone, isSelected = false) =>
    card.evaluate(
      (el, [tone, isSelected]) => {
        const copy = el.cloneNode(true)
        copy.classList.toggle('sel', isSelected)
        delete copy.dataset.tone
        if (tone) copy.dataset.tone = tone
        el.after(copy)
        const { boxShadow } = getComputedStyle(copy)
        copy.remove()
        return boxShadow
      },
      [tone, isSelected],
    )
  assert.doesNotMatch(await border(''), orange)
  assert.match(await border('warn'), orange)
  assert.match(await border('warn', true), orange, 'also while it is selected')
  assert.notEqual(await border('', true), await border(''), 'a selected one that doesn’t need you has a ring of its own')
})

test('a click outside a ticket closes it, and a click or a drag from inside or a click on another card doesn’t', async () => {
  await nav('tickets')
  const first = page.locator('[data-ticket=ENG-1]')
  const sheet = page.locator('aside[aria-label=ENG-1]')
  const title = page.getByTestId('titlebar').getByRole('heading', { name: 'Tickets', exact: true })
  await first.click()
  await sheet.getByRole('article', { name: 'Description' }).waitFor()

  await sheet.locator('.ticket-head h2').click()
  assert.equal(await sheet.count(), 1, 'a click inside closed the ticket')

  const from = await sheet.locator('.ticket-head h2').boundingBox()
  const to = await title.boundingBox()
  await page.mouse.move(from.x + 5, from.y + 5)
  await page.mouse.down()
  await page.mouse.move(to.x + 5, to.y + 5, { steps: 4 })
  await page.mouse.up()
  await t.painted()
  assert.equal(await sheet.count(), 1, 'a drag that began inside closed the ticket')

  await page.getByRole('button', { name: 'Collapse sidebar' }).click()
  await page.getByRole('button', { name: 'Expand sidebar' }).click()
  assert.equal(await sheet.count(), 1, 'folding the sidebar closed the ticket')

  await title.click()
  await sheet.waitFor({ state: 'detached' })

  await first.click()
  await sheet.waitFor()
  await page.locator('[data-ticket=ENG-2]').click({ position: { x: 6, y: 6 } })
  await page.locator('aside[aria-label=ENG-2]').waitFor()
  assert.equal(await sheet.count(), 0)
  await title.click()
  await page.locator('aside[aria-label=ENG-2]').waitFor({ state: 'detached' })
})

const isOnTop = locator =>
  locator.evaluate(el => {
    const r = el.getBoundingClientRect()
    return [0.02, 0.5, 0.98].every(x => [0.02, 0.5, 0.98].every(y => el.contains(document.elementFromPoint(r.left + r.width * x, r.top + r.height * y))))
  })

test('New agent and the terminal panel open over the Hub’s ticket panel', async () => {
  await nav('hub')
  await page.locator('[data-widget=tickets]').getByRole('button', { name: /^Open ENG-1 / }).click()
  const sheet = page.locator('.hub-peek aside[aria-label=ENG-1]')
  await sheet.waitFor()
  await page.keyboard.press('Control+n')
  const dialog = page.getByRole('dialog', { name: 'New agent' })
  await dialog.waitFor()
  assert.equal(await isOnTop(dialog), true, 'the ticket panel covers New agent')
  await t.shot('newagent-over-ticket')
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })
  assert.equal(await sheet.count(), 1, 'closing New agent closed the ticket too')
  await page.keyboard.press('Control+`')
  const panel = page.getByTestId('terminal-panel')
  await until('the terminal panel on top', () => isOnTop(panel))
  await page.keyboard.press('Control+`')
})

test('a click outside the Hub’s ticket panel closes it and keeps the details typed there', async () => {
  await nav('tickets')
  await nav('hub')
  const open = page.locator('[data-widget=tickets]').getByRole('button', { name: /^Open ENG-1 / })
  await open.click()
  const sheet = page.locator('.hub-peek aside[aria-label=ENG-1]')
  await sheet.getByRole('button', { name: 'Add details for the reviewer' }).click()
  const field = sheet.locator('#context-review')
  await field.fill('Use the QA login.')
  await page.locator('.hub-counts').click({ position: { x: 4, y: 4 } })
  await sheet.waitFor({ state: 'detached' })
  await open.click()
  await field.waitFor()
  assert.equal(await field.inputValue(), 'Use the QA login.')
  await sheet.getByRole('button', { name: 'Remove details for the reviewer' }).click()
})

test('the reviewer card makes an environment, picks it, drops it and picks it from the list, Escape closes only the list, and the worker takes it too', async () => {
  await nav('tickets')
  await page.locator('[data-ticket=ENG-1]').click()
  const sheet = page.locator('aside[aria-label=ENG-1]')
  const card = sheet.locator('[data-role=review]')
  const add = card.getByRole('button', { name: 'Add an environment' })
  await add.click()
  const form = card.getByRole('form', { name: 'New environment' })
  await form.getByLabel('Name', { exact: true }).fill('QA')
  await form.getByLabel('URL').fill('qa.acme.example')
  await form.getByRole('button', { name: 'Add a login' }).click()
  await form.getByLabel('Username').fill('sam')
  await form.getByLabel('Password').fill('hunter2')
  await t.shot('environment-new')
  await form.getByRole('button', { name: 'Save' }).click()
  const picked = card.locator('[data-environment=QA]')
  await picked.waitFor()
  assert.match(await picked.innerText(), /qa\.acme\.example · 1 secret/)
  await t.shot('environment-picked')
  const [saved] = (await t.d.get('/v1/environments')).body.environments
  assert.deepEqual(saved.variables, [{ name: 'URL', isSecret: false, value: QA_URL }, { name: 'USERNAME', isSecret: false, value: 'sam' }, { name: 'PASSWORD', isSecret: true }])
  await card.getByRole('button', { name: 'Don’t use QA' }).click()
  await add.click()
  const list = card.getByRole('group', { name: 'Pick an environment' })
  assert.equal(await isOnTop(list), true, 'the list is cut off')
  await t.shot('environment-list')
  await page.keyboard.press('Escape')
  await list.waitFor({ state: 'detached' })
  assert.equal(await sheet.count(), 1, 'Escape closed the ticket too')
  await add.click()
  await list.getByRole('button', { name: /^QA/ }).click()
  await picked.waitFor()
  const review = card.getByRole('checkbox', { name: 'Review the code' })
  const test = card.getByRole('checkbox', { name: 'Test it in the app' })
  await test.uncheck()
  await picked.waitFor({ state: 'detached' })
  await review.uncheck()
  assert.equal(await card.getByRole('button', { name: 'Start reviewer', exact: true }).isDisabled(), true, 'with nothing ticked there is nothing to start')
  await test.check()
  await picked.waitFor()
  const before = w.calls('claude-calls').length
  await card.getByRole('button', { name: 'Start reviewer', exact: true }).click()
  const run = await until('the reviewer', async () => w.calls('claude-calls').slice(before).find(c => c.args[0] === '--session-id'))
  assert.match(run.args.at(-1), /^https?:\S+ --test-only --fix\n/)
  assert.match(readFileSync(run.args[run.args.indexOf('--append-system-prompt-file') + 1], 'utf8'), /You test on the QA environment/)
  assert.doesNotMatch(run.args.join('\n'), /hunter2/)
  const worker = sheet.locator('[data-role=work]')
  await worker.getByRole('button', { name: 'Add an environment' }).click()
  await worker.getByRole('group', { name: 'Pick an environment' }).getByRole('button', { name: /^QA/ }).click()
  await worker.locator('[data-environment=QA]').waitFor()
  await t.shot('environment-worker')
  const earlier = w.calls('claude-calls').length
  await worker.getByRole('button', { name: 'Start worker', exact: true }).click()
  const work = await until('the worker', async () => w.calls('claude-calls').slice(earlier).find(c => c.args[0] === '--session-id'))
  assert.match(readFileSync(work.args[work.args.indexOf('--append-system-prompt-file') + 1], 'utf8'), /You test on the QA environment/)
})

test('Automations: turn a Jira column on, change its setting, turn it off, and Tickets has no Automation tab', async () => {
  const rules = async () => (await t.d.get('/v1/automations')).body.rules.filter(r => r.event === 'column')
  await nav('tickets')
  await page.locator('[data-ticket=ENG-1]').waitFor()
  assert.equal(await page.getByRole('tablist', { name: 'Tickets views' }).getByRole('tab').count(), 2)
  await nav('automations')
  await page.locator('[data-open=column-review]').click()
  const card = page.locator('[data-topic=column-review] [data-which="s4"]')
  await card.getByRole('switch').click()
  await until('the rule saved', async () => (await rules()).length === 1)
  const [r] = await rules()
  assert.deepEqual([r.which, r.act, r.opt, r.isOn], ['s4', 'review', 'report', true])
  await card.getByLabel(/^What it may do/).selectOption('fix')
  await until('its setting saved', async () => (await rules())[0]?.opt === 'fix')
  await card.getByRole('switch').click()
  await until('the rule off', async () => (await rules())[0]?.isOn === false)
})

test('Automations: everyone’s answer changes, a name GitHub can’t have is refused, and Escape closes the search', async () => {
  const gates = async () => (await t.d.get('/v1/automations')).body.rules.filter(r => r.app === 'github' && r.event === 'comment').map(r => `${r.which} ${r.gate}`)
  await nav('automations')
  await page.locator('[role=tab][data-tab=github]').click()
  await page.locator('[data-open=comment]').click()
  const panel = page.locator('[data-topic=comment]')
  await panel.locator('[data-which=rest] select.auto-answer').selectOption('auto')
  await until('the answer saved', async () => (await gates()).includes('rest auto'))
  await panel.getByRole('button', { name: 'Add a person' }).click()
  const search = panel.getByLabel('Filter people')
  await search.fill('not a name')
  await search.press('Enter')
  await panel.getByRole('status').waitFor()
  await page.keyboard.press('Escape')
  await panel.getByRole('dialog').waitFor({ state: 'detached' })
})

test('a board card names its ticket’s parent, cuts a long name to fit, and leaves it out when there is none', async () => {
  await nav('tickets')
  const parent = key => page.locator(`main[aria-label=Tickets] [data-ticket=${key}]`).getByTitle(/^Parent: /)
  await parent('ENG-1').waitFor()
  assert.equal(await parent('ENG-1').innerText(), 'Partner API')
  const long = await parent('ENG-2').evaluate(tag => {
    const text = tag.querySelector('.ellipsis')
    return { isCut: text.scrollWidth > text.clientWidth, isInside: tag.getBoundingClientRect().right <= tag.closest('.card').getBoundingClientRect().right }
  })
  assert.deepEqual(long, { isCut: true, isInside: true })
  assert.equal(await parent('ENG-3').count(), 0)
})

test('the Tickets board filter narrows the cards, names a query with no match, and is not on Drafts', async () => {
  await nav('tickets')
  const cards = page.locator('[data-ticket]')
  await page.locator('[data-ticket=ENG-1]').waitFor()
  const all = await cards.count()
  const filter = page.getByLabel('Filter tickets')
  const keys = () => cards.evaluateAll(els => els.map(e => e.dataset.ticket).sort())
  await filter.fill('REFUNDS')
  await until('the title match', async () => (await keys()).join() === 'ENG-3')
  await filter.fill('unassigned')
  await until('the assignee matches', async () => (await keys()).join() === 'ENG-1,ENG-4')
  await filter.fill('no such ticket')
  await page.getByText('No ticket matches “no such ticket”').waitFor()
  assert.equal(await cards.count(), 0)
  await page.getByRole('tab', { name: 'Drafts' }).click()
  await until('no filter on Drafts', async () => (await filter.count()) === 0)
  await page.getByRole('tab', { name: 'Board' }).click()
  await filter.fill('')
  await until('every card back', async () => (await cards.count()) === all)
})

test('the palette shows 6 tickets, then all of them, by keyboard, and stays on screen when narrow', async () => {
  await t.app.evaluate(({ ipcMain }) => {
    const handlers = ipcMain._invokeHandlers
    const real = handlers.get('api:call')
    globalThis.restoreCalls = () => handlers.set('api:call', real)
    handlers.set('api:call', async (e, method, path, ...rest) => {
      const reply = await real(e, method, path, ...rest)
      if (method !== 'GET' || path !== '/v1/tickets') return reply
      const extra = Array.from({ length: 20 }, (_, i) => ({ ...reply.body.tickets[0], key: `ENG-${100 + i}`, title: `Extra ticket ${i} ${'with a long title '.repeat(5)}` }))
      return { ...reply, body: { ...reply.body, tickets: [...reply.body.tickets, ...extra] } }
    })
  })
  const size = await t.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getSize())
  try {
    await nav('board')
    await page.keyboard.press('Control+k')
    const dialog = page.getByRole('dialog', { name: 'Search or run' })
    await dialog.waitFor()
    assert.ok((await dialog.boundingBox()).width > 660)
    await page.keyboard.type('extra ticket')
    const rows = dialog.getByRole('option', { name: /^ENG-\d+ · Extra ticket/ })
    const more = dialog.getByRole('option', { name: 'Show 14 more tickets' })
    await more.waitFor()
    assert.equal(await rows.count(), 6)
    for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowDown')
    assert.equal(await more.getAttribute('aria-selected'), 'true')
    await page.keyboard.press('Enter')
    await until('every ticket', async () => (await rows.count()) === 20)
    assert.equal(await rows.nth(6).getAttribute('aria-selected'), 'true')
    for (let i = 0; i < 13; i++) await page.keyboard.press('ArrowDown')
    const last = rows.nth(19)
    assert.equal(await last.getAttribute('aria-selected'), 'true')
    const [row, list] = [await last.boundingBox(), await dialog.getByRole('listbox').boundingBox()]
    assert.ok(row.y >= list.y && row.y + row.height <= list.y + list.height + 1, 'the last ticket is out of view')
    await t.shot('palette-tickets')
    await t.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(960, 600))
    await until('the palette on screen', async () => {
      const [b, w, h] = [await dialog.boundingBox(), await page.evaluate(() => innerWidth), await page.evaluate(() => innerHeight)]
      return w < 1000 && b.x >= 0 && b.x + b.width <= w && b.y + b.height <= h
    })
    await dialog.getByLabel('Search or run').fill('119')
    await until('the key number', async () => (await rows.count()) === 1)
    await page.keyboard.press('Enter')
    await page.locator('aside[aria-label=ENG-119]').waitFor()
  } finally {
    await t.app.evaluate(({ BrowserWindow }, [w, h]) => {
      globalThis.restoreCalls()
      BrowserWindow.getAllWindows()[0].setSize(w, h)
    }, size)
  }
})

test('a palette row keeps the focus when tickets load in above it', async () => {
  await t.app.evaluate(({ ipcMain }) => {
    const handlers = ipcMain._invokeHandlers
    const real = handlers.get('api:call')
    const held = new Promise(r => (globalThis.releaseTickets = r))
    globalThis.restoreCalls = () => handlers.set('api:call', real)
    handlers.set('api:call', async (e, method, path, ...rest) => {
      if (method === 'GET' && path === '/v1/tickets') await held
      return real(e, method, path, ...rest)
    })
  })
  try {
    await page.reload()
    await page.getByTestId('connection').filter({ hasText: 'live' }).waitFor()
    await nav('board')
    await page.keyboard.press('Control+k')
    const dialog = page.getByRole('dialog', { name: 'Search or run' })
    const row = dialog.getByRole('option', { name: 'Automations What happens on its own' })
    await row.focus()
    assert.equal(await dialog.getByRole('option', { name: /^ENG-1 · / }).count(), 0)
    await t.app.evaluate(() => globalThis.releaseTickets())
    await dialog.getByRole('option', { name: /^ENG-1 · / }).waitFor()
    assert.equal(await row.evaluate(el => el === document.activeElement), true, 'the row lost the focus')
  } finally {
    await t.app.evaluate(() => {
      globalThis.releaseTickets()
      globalThis.restoreCalls()
    })
  }
})

test('the Hub’s Ticket board shows the board’s columns, opens a ticket and moves one with a drag', async () => {
  await nav('tickets')
  const main = page.locator('main[aria-label=Tickets]')
  await main.locator('[data-ticket=ENG-1]').waitFor()
  await nav('hub')
  await page.getByRole('button', { name: 'Edit layout' }).click()
  await page.getByRole('button', { name: 'Add a widget' }).click()
  await page.getByRole('button', { name: 'Add Ticket board' }).click()
  await page.getByTestId('titlebar').getByRole('button', { name: 'Done' }).click()
  const board = page.locator('[data-widget=ticket-board]')
  const card = board.locator('[data-ticket=ENG-1]')
  await card.waitFor()
  await t.shot('hub-ticket-board')
  assert.equal(await card.getByTitle('Parent: Partner API').innerText(), 'Partner API')
  assert.equal(await board.locator('[data-ticket=ENG-3]').getByTitle(/^Parent: /).count(), 0)
  assert.deepEqual(await board.getByRole('heading', { level: 3 }).locator('span:first-child').allInnerTexts(), ['To Do', 'In Progress', 'In Review', 'Done'])

  await card.click()
  await page.locator('.hub-peek aside[aria-label=ENG-1]').waitFor()
  await page.locator('.hub-counts').click({ position: { x: 4, y: 4 } })
  await page.locator('.hub-peek').waitFor({ state: 'detached' })

  const lane = await card.evaluate(el => el.closest('[data-column]').getAttribute('aria-label').split(':')[0])
  const review = board.getByRole('region', { name: `${lane}: In Review` })
  const asked = () => w.calls('jira-calls').filter(c => c.url.endsWith('/issue/ENG-1/transitions') && c.body.transition.id === '41').length
  const release = await t.holdReplies('/ENG-1/move?wait=true', 'POST')
  await card.hover()
  await page.mouse.down()
  const target = await review.boundingBox()
  await page.mouse.move(target.x + 40, target.y + 12, { steps: 12 })
  await review.and(board.locator('[data-over]')).waitFor()
  await page.mouse.up()
  await release.isHeld()
  await review.locator('[data-ticket=ENG-1][data-moving]').waitFor()
  await release()
  await review.locator('[data-ticket=ENG-1]:not([data-moving])').waitFor()
  assert.equal(asked(), 1)

  await board.hover()
  await board.getByRole('button', { name: 'Ticket board options' }).click()
  await board.getByRole('menuitemradio', { name: 'Mine' }).click()
  await until('only my tickets', async () => (await board.locator('[data-column][aria-label^=Unassigned]').count()) === 0)
  await t.shot('hub-ticket-board-mine')
})

async function holdStart(refusal) {
  await t.app.evaluate(({ ipcMain }, answer) => {
    const handlers = ipcMain._invokeHandlers
    const real = handlers.get('api:call')
    globalThis.startsAsked = 0
    const wait = new Promise(resolve => {
      globalThis.releaseStart = () => {
        handlers.set('api:call', real)
        resolve()
      }
    })
    handlers.set('api:call', async (e, method, path, ...rest) => {
      if (method !== 'POST' || !/\/tickets\/[^/]+\/agents\b/.test(path)) return real(e, method, path, ...rest)
      globalThis.startsAsked++
      await wait
      return answer ?? real(e, method, path, ...rest)
    })
  }, refusal)
  return { release: () => t.app.evaluate(() => globalThis.releaseStart()), asked: () => t.app.evaluate(() => globalThis.startsAsked) }
}

test('a ticket’s agent says it is starting until it is listed, also after the ticket is closed, and a failed start gives the details back', async () => {
  await nav('tickets')
  const ticket = page.locator('[data-ticket=ENG-3]')
  await ticket.click()
  const sheet = page.locator('aside[aria-label=ENG-3]')
  const card = sheet.locator('[data-role=work]')
  const start = card.getByRole('button', { name: 'Start worker', exact: true })
  const starting = card.locator('.shimmer', { hasText: 'Starting…' })
  const field = card.locator('#context-work')
  await card.getByRole('button', { name: 'Add details for the worker' }).click()
  await field.fill('Page the history call.')
  await t.shot('ticket-start-before')

  const refused = await holdStart({ status: 500, type: '', body: { title: 'no room for it' } })
  await start.click()
  await starting.waitFor()
  await t.shot('ticket-starting')
  assert.equal(await start.isDisabled(), true)
  assert.equal(await field.count(), 0, 'what was sent can still be edited')
  assert.equal(await sheet.locator('[data-role=review] .shimmer').count(), 0, 'the other role says it starts too')
  await page.keyboard.press('Escape')
  await sheet.waitFor({ state: 'detached' })
  await ticket.click()
  await starting.waitFor()
  await refused.release()
  await field.waitFor()
  assert.equal(await field.inputValue(), 'Page the history call.')
  assert.equal(await starting.count(), 0)
  assert.equal(await refused.asked(), 1)
  await page.keyboard.press('Escape')
  await sheet.waitFor({ state: 'detached' })
  await ticket.click()
  assert.equal(await field.inputValue(), 'Page the history call.', 'Escape threw away what was written')

  const held = await holdStart()
  await start.click()
  await starting.waitFor()
  await page.keyboard.press('Escape')
  await sheet.waitFor({ state: 'detached' })
  await ticket.click()
  await starting.waitFor()
  await card.evaluate(el => {
    globalThis.cardSaid = []
    new MutationObserver(() => globalThis.cardSaid.push(el.querySelector('.said').innerText)).observe(el, { subtree: true, childList: true, characterData: true })
  })
  await held.release()
  await card.getByRole('button', { name: 'Go to session: worker' }).waitFor()
  assert.equal(await starting.count(), 0)
  const said = await page.evaluate(() => globalThis.cardSaid)
  assert.match(said.at(-1) ?? '', /^Working/)
  assert.deepEqual(said.filter(x => /Not started/.test(x)), [], 'it went back to Not started before the agent was listed')

  const listed = async () => (await t.d.get('/v1/tickets')).body.tickets.find(x => x.key === 'ENG-3')
  const id = (await listed()).agents.work
  await until('the worker transcript', async () => (await t.d.get(`/v1/agents/${encodeURIComponent(id)}/transcript`)).body.turns?.length > 0)
  assert.equal((await t.d.call('POST', `/v1/agents/${encodeURIComponent(id)}/close`)).status, 200)
  await until('the worker among the past agents', async () => (await listed()).ended?.work?.hasFolder)
  const reopen = card.getByRole('button', { name: 'Reopen', exact: true })
  await reopen.and(page.locator(':enabled')).waitFor()
  assert.equal(await field.count(), 0, 'details that were sent are back in the box')
  const again = await holdStart()
  await reopen.click()
  await card.locator('.shimmer', { hasText: 'Reopening…' }).waitFor()
  await again.release()
  await until('the worker back', async () => (await listed()).agents.work)
})

import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { after, before, beforeEach, test } from 'node:test'
import { stays } from '../../tests/stays.ts'
import { launch, showWindow, until } from './harness.mjs'

let t
let d
let w
let page
let nav
const library = []

before(async () => {
  t = await launch()
  ;({ d, w, page, nav } = t)
  page.on('request', r => r.url().includes('/mermaid/') && library.push(r.url()))
})

after(async () => {
  await t?.close()
})

beforeEach(async () => {
  await t.escape()
  await nav('board')
  await t.settled()
})

const visit = async ([first, ...rest]) => {
  if (!first) return
  await nav(first)
  await t.settled()
  await visit(rest)
}
const main = () => page.locator('.app-page')
const isDrawnAgain = async run => {
  await page.evaluate(() => {
    globalThis.drawn = []
    const isClock = m => (m.target.nodeType === 1 ? m.target : m.target.parentElement)?.closest('.age, .todo-meta, .glyph')
    globalThis.drawnBy = new MutationObserver(list => globalThis.drawn.push(...list.filter(m => !isClock(m)).map(m => `${m.type} ${m.target.nodeName} ${m.target.className ?? ''}`)))
    globalThis.drawnBy.observe(document.querySelector('.app-page'), { childList: true, subtree: true, characterData: true, attributes: true })
  })
  await run()
  await t.painted()
  return page.evaluate(() => {
    globalThis.drawnBy.disconnect()
    return globalThis.drawn
  })
}

const settingOf = async key => (await d.get('/v1/settings')).body.sections.flatMap(x => x.rows).find(r => r.key === key)?.value
const unheard = async run => {
  await t.app.evaluate(({ BrowserWindow }) => {
    const { webContents } = BrowserWindow.getAllWindows()[0]
    const real = webContents.send.bind(webContents)
    webContents.send = (channel, ...args) => channel !== 'api:event' && real(channel, ...args)
    globalThis.hearAgain = () => {
      webContents.send = real
    }
  })
  try {
    await run()
  } finally {
    await t.app.evaluate(() => globalThis.hearAgain())
    await t.catchUp()
    await t.settled()
  }
}

test('a page opened again shows what it held while the backend is still busy, and stays as it is when nothing changed', async () => {
  await nav('todo')
  const row = page.locator('[data-todo]').first()
  await row.waitFor()
  const title = await row.locator('b').first().innerText()
  await t.settled()
  await nav('board')
  const release = await t.holdReplies('/v1/todos')
  await nav('todo')
  await release.isHeld()
  assert.equal(await row.locator('b').first().innerText(), title)
  assert.equal(await main().getByText('Reading the list…').count(), 0)
  assert.deepEqual(await isDrawnAgain(async () => {
    await release()
    await t.settled()
  }), [])
})

test('a list that changed while another page was open is never shown as it was', async () => {
  await nav('todo')
  const row = page.locator('[data-todo]').first()
  await row.waitFor()
  const id = await row.getAttribute('data-todo')
  const was = await row.locator('b').first().innerText()
  await nav('board')
  await t.settled()
  const reads = await t.heard('GET /v1/todos?done=false')
  await d.call('PATCH', `/v1/todos/${id}`, { title: 'Said in other words' })
  await until('the app to hear of it', async () => (await t.heard('GET /v1/todos?done=false')) > reads)
  const release = await t.holdReplies('/v1/todos')
  await nav('todo')
  await release.isHeld()
  assert.equal(await main().getByText(was, { exact: true }).count(), 0)
  await main().getByText('Reading the list…').waitFor()
  await release()
  await main().getByText('Said in other words').waitFor()
  await d.call('PATCH', `/v1/todos/${id}`, { title: was })
})

test('a todo is edited from an answer heard since its page opened', async () => {
  await nav('todo')
  await page.locator('[data-todo]').first().waitFor()
  await t.settled()
  await nav('board')
  const release = await t.holdReplies('/v1/todos')
  await nav('todo')
  await release.isHeld()
  await page.locator('[data-todo]').first().getByRole('button', { name: 'Edit' }).click()
  await t.painted()
  const form = page.getByRole('dialog', { name: 'Edit todo' })
  assert.equal(await form.count(), 0)
  assert.equal(await page.locator('[data-todo]').first().getByRole('button', { name: 'Opening…' }).isDisabled(), true)
  await release()
  await form.waitFor()
})

test('New agent fills again from the answer it waits for, except what was picked', async () => {
  await nav('settings')
  await d.call('PATCH', '/v1/settings', { 'newAgent.task.model': 'haiku' })
  const model = page.locator('[data-setting="newAgent.task.model"]')
  await page.getByLabel('Filter settings').fill('newAgent.task.model')
  await until('the page to follow', async () => (await model.getByRole('combobox').inputValue()) === 'haiku')
  await page.getByLabel('Filter settings').fill('')
  await t.settled()
  await nav('board')
  await unheard(async () => {
    await d.call('PATCH', '/v1/settings', { 'newAgent.task.model': 'opus', 'newAgent.task.mode': 'plan' })
    const release = await t.holdReplies('/v1/settings')
    await page.keyboard.press('Control+n')
    const dialog = page.getByRole('dialog', { name: 'New agent' })
    const picked = name => dialog.getByRole('combobox', { name }).inputValue()
    await release.isHeld()
    assert.equal(await picked('Model'), 'haiku', 'it opens with what the app holds')
    await dialog.getByRole('combobox', { name: 'Permission mode' }).selectOption('acceptEdits')
    await release()
    await until('the saved model', async () => (await picked('Model')) === 'opus')
    assert.equal(await picked('Permission mode'), 'acceptEdits')
    await t.escape()
  })
  await d.resetSetting('newAgent.task.model')
  await d.resetSetting('newAgent.task.mode')
})

test('Add a monitor fills again from the answer it waits for, except what was picked', async () => {
  await d.call('POST', '/v1/prs/refresh?wait=true')
  await nav('monitors')
  await t.view('PRs').click()
  const add = page.getByRole('button', { name: 'Add a monitor' }).first()
  await add.waitFor()
  await t.settled()
  await nav('board')
  await unheard(async () => {
    await d.call('PATCH', '/v1/settings', { 'newAgent.pr.model': 'opus', 'newAgent.pr.effort': 'low' })
    const release = await t.holdReplies('/v1/prs')
    await nav('monitors')
    await t.view('PRs').click()
    await release.isHeld()
    await add.click()
    const form = page.getByRole('complementary', { name: 'Add a monitor' })
    const picked = name => form.getByRole('combobox', { name }).inputValue()
    assert.notEqual(await picked('Model'), 'opus')
    await form.getByRole('combobox', { name: 'Effort' }).selectOption('high')
    await release()
    await until('the saved model', async () => (await picked('Model')) === 'opus')
    assert.equal(await picked('Effort'), 'high')
  })
  await d.resetSetting('newAgent.pr.model')
  await d.resetSetting('newAgent.pr.effort')
})

test('a host that is listed already, in other letters, leaves the list free to change', async () => {
  const HOST = 'forge.example.com'
  const was = await settingOf('monitors.githubHosts')
  await d.call('PATCH', '/v1/settings', { 'monitors.githubHosts': [...was, HOST] })
  await nav('settings')
  await page.getByLabel('Filter settings').fill('host')
  const row = page.locator('[data-setting="monitors.githubHosts"]')
  const remove = row.getByRole('button', { name: `Remove ${HOST}` })
  await remove.waitFor()
  await row.getByRole('button', { name: 'Add a host' }).click()
  await row.locator('input').fill(HOST.toUpperCase())
  await row.locator('input').press('Enter')
  await row.getByRole('button', { name: 'Add a host' }).waitFor()
  await t.settled()
  assert.equal(await remove.isDisabled(), false)
  await remove.click()
  await until('the host to go', async () => !(await settingOf('monitors.githubHosts')).includes(HOST))
  await page.getByLabel('Filter settings').fill('')
})

test('settings.json changed by hand reaches the page that is open', async () => {
  await nav('settings')
  await page.locator('[data-section=general]').click()
  const size = page.locator('[data-setting="general.terminalTextSize"] .setting-typed input')
  await size.waitFor()
  const file = w.env.AGENT_HUB_SETTINGS
  const saved = readFileSync(file, 'utf8')
  writeFileSync(file, JSON.stringify({ ...JSON.parse(saved), 'general.terminalTextSize': 17 }))
  await until('the page to follow', async () => (await size.inputValue()) === '17')
  writeFileSync(file, saved)
})

test('a window of its own hears of what the main one changed', async () => {
  await page.evaluate(() => window.dominus.win.popOut({ kind: 'page', page: 'todo' }))
  const pop = await until('the window', () => t.app.windows().find(p => p.url().endsWith('#pop/page/todo')))
  await pop.locator('[data-todo]').first().waitFor()
  await nav('todo')
  const row = page.locator('[data-todo]').filter({ has: page.getByRole('button', { name: 'Done' }) }).first()
  const id = await row.getAttribute('data-todo')
  await row.getByRole('button', { name: 'Done' }).click()
  await pop.locator(`[data-todo="${id}"]`).waitFor({ state: 'detached' })
  await d.call('PATCH', `/v1/todos/${id}`, { isDone: false })
  await pop.locator(`[data-todo="${id}"]`).waitFor()
  await page.evaluate(async () => {
    for (const x of await window.dominus.win.list()) if (x.address) window.dominus.win.closePopout(x.id)
  })
})

test('settings are read once for every page, and again when they change', async () => {
  const pages = ['session', 'approvals', 'monitors', 'todo', 'tickets', 'board']
  await visit(pages)
  const reads = await t.asked('GET /v1/settings')
  await visit(pages)
  assert.equal(await t.asked('GET /v1/settings'), reads)
  await nav('session')
  await d.call('PATCH', '/v1/settings', { 'hub.askStopAgent': false })
  await until('the settings to be read again', async () => (await t.heard('GET /v1/settings')) > reads)
  await d.resetSetting('hub.askStopAgent')
})

test('the agent list finds a past agent among those it holds at once, and asks for one search at a time', async () => {
  await nav('session')
  await page.getByRole('button', { name: 'Find agents' }).click()
  const box = page.getByRole('textbox', { name: 'Find an agent' })
  const group = page.locator('[data-group=past]')
  await group.waitFor()
  await t.settled()
  const release = await t.holdReplies('q=login')
  await box.fill('login')
  await release.isHeld()
  await group.locator('[data-past=s-past]').waitFor()
  assert.equal(await group.getByText('Reading the past agents…').isVisible(), false)
  await box.fill('login-')
  await box.fill('login-r')
  await box.fill('login-re')
  await release()
  await until('the last search', () => t.heard('GET /v1/history?limit=100&q=login-re'))
  assert.equal(await t.asked('GET /v1/history?limit=100&q=login-'), 1, 'the words typed meanwhile are left out')
  await group.locator('[data-past=s-past]').waitFor()
  await box.fill('')
  await page.getByRole('button', { name: 'Find agents' }).click()
})

test('the drawing library loads once the pointer rests on Diagrams, before it is opened, and never by itself', async () => {
  const tile = page.locator('nav[aria-label=Dominus] [data-screen=diagrams]')
  assert.deepEqual(library, [])
  await tile.evaluate(el => {
    el.dispatchEvent(new PointerEvent('pointerenter'))
    el.dispatchEvent(new PointerEvent('pointerleave'))
  })
  await stays('the pointer only passed over it', () => library.length === 0, 300)
  await tile.hover()
  await until('the parts a flowchart takes', () => ['mermaid.esm', 'flowDiagram', 'elk'].every(part => library.some(url => url.split('/').at(-1).startsWith(part))), 30_000)
  await nav('diagrams')
  const img = page.getByTestId('diagram-image')
  await img.waitFor()
  assert.ok((await img.evaluate(async i => (await i.decode(), i.naturalWidth))) > 1, 'mermaid.js drew it, not the 1px PNG')
})

test('a hidden window reads and draws nothing, and shows the newest as soon as it is back', async () => {
  await nav('todo')
  await page.locator('[data-todo]').first().waitFor()
  await t.settled()
  await showWindow(page, false)
  const reads = await t.asked('GET /v1/todos')
  const drawn = await isDrawnAgain(async () => {
    await w.addTodos({ title: 'Came while hidden', cat: 'bug', note: '', by: 'claude', done: null, root: '', repo: '' })
    await until('the backend to know it', async () => (await d.get('/v1/todos?done=false')).body.todos.some(x => x.title === 'Came while hidden'))
    await stays('nothing is read', async () => (await t.asked('GET /v1/todos')) === reads, 1000)
  })
  assert.deepEqual(drawn, [])
  await showWindow(page, true)
  await main().getByText('Came while hidden').waitFor({ timeout: 1000 })
})

test('a diagram seen before shows at once, and is drawn again when its source changed', async () => {
  const img = page.getByTestId('diagram-image')
  const reading = page.getByText('Reading the diagram…')
  const look = () => img.evaluate(async i => (await i.decode(), { src: i.src, width: i.naturalWidth }))
  await nav('diagrams')
  await img.waitFor()
  const first = await look()
  await nav('board')
  const release = await t.holdReplies('/source')
  await nav('diagrams')
  await release.isHeld()
  assert.deepEqual(await look(), first)
  assert.equal(await reading.count(), 0)
  await release()
  await t.settled()
  assert.deepEqual(await look(), first)
  await nav('board')
  await t.app.evaluate(({ ipcMain }) => {
    const handlers = ipcMain._invokeHandlers
    const real = handlers.get('api:call')
    globalThis.saySource = said =>
      handlers.set('api:call', async (e, method, path, ...rest) => {
        const reply = await real(e, method, path, ...rest)
        return said && path.endsWith('/source') ? { ...reply, ...said } : reply
      })
  })
  const saySource = said => t.app.evaluate((_, x) => globalThis.saySource(x), said)
  await saySource({ status: 0, body: { title: 'no answer' } })
  await nav('diagrams')
  await t.settled()
  assert.deepEqual(await look(), first, 'it stays while dominusd does not answer')
  await nav('board')
  await saySource({ body: { kind: 'svg', source: '<svg viewBox="0 0 321 123"><rect width="9" height="9"/></svg>' } })
  await nav('diagrams')
  await until('the new picture', async () => (await look()).width === 321)
  await nav('board')
  await saySource({ body: { kind: 'mermaid', source: 'not a diagram' } })
  const releaseImage = await t.holdReplies('/image')
  await nav('diagrams')
  await releaseImage.isHeld()
  await reading.waitFor()
  assert.equal(await img.count(), 0, 'the old picture is gone while the new one is read')
  await releaseImage()
  await until('the picture file', async () => (await look()).width === 1)
  await nav('board')
  await saySource(null)
  await nav('diagrams')
  await until('the first picture', async () => (await look()).width === first.width)
  assert.notEqual((await look()).src, first.src)
})

test('a past agent is reopened and removed only from its own answer', async () => {
  await nav('session')
  const group = page.locator('[data-group=past]')
  await group.locator('.side-group-head').click()
  const release = await t.holdReplies('ids=s-past')
  await group.locator('[data-past=s-past]').click()
  await release.isHeld()
  const past = page.getByRole('region', { name: 'Past session' })
  await past.getByRole('button', { name: 'Remove from Past' }).click()
  await past.getByRole('button', { name: 'Reopen', exact: true }).click()
  await past.getByRole('button', { name: 'Reopening…' }).waitFor()
  assert.equal(await page.getByRole('alertdialog').count(), 0)
  assert.equal(await t.asked('POST /v1/history/s-past/reopen'), 0)
  await release()
  assert.match(await t.answer(false), /Remove .* from Past/)
  await until('it to be reopened', () => t.asked('POST /v1/history/s-past/reopen'))
})

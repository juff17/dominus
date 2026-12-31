import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'
import { launch, until } from './harness.mjs'

let t
let d
let page
let nav
const library = []

before(async () => {
  t = await launch()
  ;({ d, page, nav } = t)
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
  await release()
  await form.waitFor()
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
  assert.equal(await group.getByText('Reading the past agents…').count(), 0)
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

test('the drawing library is there before Diagrams is opened', async () => {
  await until('the parts a flowchart takes, once nobody touches the app', () => ['mermaid.esm', 'flowDiagram', 'elk'].every(part => library.some(url => url.split('/').at(-1).startsWith(part))), 30_000)
  await nav('diagrams')
  const img = page.getByTestId('diagram-image')
  await img.waitFor()
  assert.ok((await img.evaluate(async i => (await i.decode(), i.naturalWidth))) > 1, 'mermaid.js drew it, not the 1px PNG')
})

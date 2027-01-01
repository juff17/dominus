import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { asAgent } from '../../tests/fixtures/logs/agent.mjs'
import { fill, withLogs } from '../../tests/fixtures/logs/box.mjs'
import { launch, until } from './harness.mjs'
import { STORE, STORE_WORKER } from '../../tests/fixtures/names.ts'

const MIN = 60_000
let t
let d
let page
let box
const procs = []

const widget = type => page.locator(`[data-widget=${type}]`)
const button = (name, inside = page) => inside.getByRole('button', { name, exact: typeof name === 'string' })
const saved = async type => (await d.get('/v1/hub')).body.widgets.find(w => w.type === type)
const workerLog = (at, text) => box.podLog(STORE, 'upload-worker-7b9d4c5f6-k2xaa', 'worker', at, text)

before(async () => {
  t = await launch({
    prepare: w => {
      box = withLogs(w, { pace: '0.1', isQuiet: true })
      for (const n of [1, 2]) workerLog(Date.now() - 120 * MIN + n, `level=error msg="two hours ago" n=${n}`)
      fill(box, Date.now())
    },
  })
  ;({ page, d } = t)
  page.setDefaultTimeout(8000)
  await t.nav('hub')
})
after(async () => {
  for (const p of procs) p.kill('SIGKILL')
  await t?.close()
})

test('Hub: Log tail follows the service picked for it, while the layout is still being edited', async () => {
  await button('Edit layout').click()
  await button('Add a widget').click()
  await button('Add Log tail').click()
  await button('Add a widget').click()
  await button('Add Log watchers').click()
  const tail = widget('log-tail')
  await button('Pick a service', tail).click()
  await button(/^prod-1/, tail).click()
  await button(/^petstore/, tail).click()
  await t.shot('hub-log-tail-picking')
  await button(/^upload-worker/, tail).click()
  await tail.getByText('upload-worker · prod-1').waitFor()
  await button('Done').click()
  await tail.locator('.hw-tail-row').first().waitFor()
  await until('the service to be saved', async () => (await saved('log-tail'))?.option === STORE_WORKER)
  workerLog(Date.now(), 'level=error msg="the newest line"')
  await tail.locator('.hw-tail-row').filter({ hasText: 'the newest line' }).waitFor()
})

test('Hub: Log tail counts errors over the time you pick, and remembers it', async () => {
  const tail = widget('log-tail')
  const count = tail.locator('.hw-tally')
  const errors = async () => Number(/^([\d,]+)\+? error/.exec(await count.innerText())?.[1] ?? Number.NaN)
  await until('the last minute to be counted', async () => (await errors()) >= 1)
  const now = await errors()
  for (let i = 0; i < 3; i++) workerLog(Date.now() - i, `level=error msg="one more" n=${i}`)
  await until('the new errors', async () => (await errors()) >= now + 3)
  const minute = await errors()
  const span = tail.getByLabel('Count errors and warnings in the last')
  assert.deepEqual(await span.locator('option').allInnerTexts(), ['1 min', '5 min', '15 min', '30 min', '1 hour', '4 hours', '1 day'])
  await span.selectOption('1d')
  await until('the last day to be counted', async () => (await errors()) > minute)
  assert.equal(await errors(), 8, 'two of two hours ago, two the service starts with, the newest and three more')
  await until('the span to be saved', async () => (await saved('log-tail'))?.span === '1d')
  await t.shot('hub-log-tail')
})

test('Hub: Log tail pauses, and a line opens in Logs', async () => {
  const tail = widget('log-tail')
  await button('Pause', tail).click()
  workerLog(Date.now(), 'level=info msg="said while paused"')
  await button('Resume', tail).click()
  const row = tail.locator('.hw-tail-row').filter({ hasText: 'said while paused' })
  await row.click()
  await page.locator('.log-line.on, .log-line').filter({ hasText: 'said while paused' }).first().waitFor()
  await t.nav('hub')
  await tail.locator('.hw-tail-row').first().waitFor()
})

test('Hub: a line clicked in a popped-out Hub opens its service and line in the main window', async () => {
  await page.locator('nav[aria-label=Dominus] [data-screen=hub]').click({ modifiers: ['Control'] })
  const pop = await until('the popped-out Hub', () => t.app.windows().find(p => p.url().endsWith('#pop/page/hub')))
  await t.nav('board')
  await page.evaluate(() => localStorage.removeItem('dominus.logs.live'))
  workerLog(Date.now(), 'level=info msg="clicked in the pop-out"')
  await pop.locator('[data-widget=log-tail] .hw-tail-row').filter({ hasText: 'clicked in the pop-out' }).click()
  await page.locator('.log-line').filter({ hasText: 'clicked in the pop-out' }).first().waitFor()
  await until('the service to be kept', () => page.evaluate(() => /upload-worker/.test(localStorage.getItem('dominus.logs.live') ?? '')))
  await page.evaluate(async () => {
    for (const w of await window.dominus.win.list()) if (w.address) window.dominus.win.closePopout(w.id)
  })
  await t.nav('hub')
})

test('Hub: Log watchers shows a finding, opens it in the side panel, and hands it to an agent', async () => {
  const list = widget('log-watchers')
  await list.getByText('Nothing is watching your logs.').waitFor()
  const r = await d.call('POST', '/v1/watchers?wait=true', { prompt: 'Tell me if the rollout goes bad' })
  const a = await asAgent(t.w, d, r.body.jobId)
  procs.push(a.proc)
  await d.call('PATCH', '/v1/watchers/me', { name: 'Upload rollout', reads: [STORE_WORKER] }, a.headers)
  await d.call('PATCH', '/v1/watchers/me', { doing: 'Comparing lines' }, a.headers)
  const hasLight = at => at.evaluate(n => n.querySelectorAll('.light').length)
  assert.equal(await hasLight(list.getByText('Comparing lines')), 1)
  await d.call('POST', '/v1/reports', { kind: 'needs_you', title: 'The rollout is stuck', why: 'tq7zz runs out of memory.', next: 'Raise the limit.' }, a.headers)
  await list.getByText('The rollout is stuck').waitFor()
  assert.equal(await hasLight(list.getByText('The rollout is stuck')), 0)
  await list.getByText('1 needs you').waitFor()
  await t.shot('hub-log-watchers')

  await button('Open Upload rollout', list).click()
  const panel = page.locator('.hub-peek[data-peek=watcher]')
  await panel.getByText('Raise the limit.').waitFor()
  await t.shot('hub-log-watcher-panel')
  await button('Close', panel).click()

  await button('Start an agent', list).click()
  assert.match(await page.getByLabel('Task').inputValue(), /^A log watcher found this in .*The rollout is stuck/)
})

test('Hub: Log watchers adds a watcher from its menu, keeps what you typed, and opens the new one', async () => {
  const list = widget('log-watchers')
  const form = page.getByRole('form', { name: 'Add a watcher' })
  const add = async () => {
    await button('Log watchers options', list).click()
    await list.getByRole('menuitem', { name: 'Add a watcher' }).click()
  }
  await t.escape()
  await t.nav('hub')
  await add()
  await form.getByLabel('What should I watch?').fill('Tell me if uploads slow down')
  await t.shot('hub-add-watcher')
  await button('Close', page.locator('.hub-peek')).click()
  await add()
  assert.equal(await form.getByLabel('What should I watch?').inputValue(), 'Tell me if uploads slow down')
  const before = (await d.get('/v1/watchers')).body.watchers.length
  await button('Add watcher', form).click()
  await page.locator('.hub-peek[data-peek=watcher] .log-one').waitFor()
  assert.equal((await d.get('/v1/watchers')).body.watchers.length, before + 1)
  await button('Close', page.locator('.hub-peek')).click()
  await add()
  assert.equal(await form.getByLabel('What should I watch?').inputValue(), '')
})

test('Hub: a watcher that starts after you left the Hub leaves no text behind', async () => {
  const list = widget('log-watchers')
  const form = page.getByRole('form', { name: 'Add a watcher' })
  const add = async () => {
    await t.nav('hub')
    await button('Log watchers options', list).click()
    await list.getByRole('menuitem', { name: 'Add a watcher' }).click()
  }
  await t.escape()
  await add()
  const release = await t.holdReplies('/v1/watchers?wait=true', 'POST')
  await form.getByLabel('What should I watch?').fill('Tell me if renders fail')
  await button('Add watcher', form).click()
  await release.isHeld()
  await t.nav('board')
  await release()
  await t.settled()
  await add()
  assert.equal(await form.getByLabel('What should I watch?').inputValue(), '')
})

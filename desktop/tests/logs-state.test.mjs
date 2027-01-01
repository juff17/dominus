import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, beforeEach, test } from 'node:test'
import { asAgent } from '../../tests/fixtures/logs/agent.mjs'
import { addLong, withLogs } from '../../tests/fixtures/logs/box.mjs'
import { stays } from '../../tests/stays.ts'
import { launch, until } from './harness.mjs'
import { PROD, STAGE, STAGE_STORE, STAGE_WORKER, STORE_API, STORE_WORKER } from '../../tests/fixtures/names.ts'

let t
let d
let page
let box
let long
const procs = []

const line = text => page.locator('.log-line').filter({ hasText: text })
const pops = () => page.locator('.log-pop')
const button = (name, inside = page) => inside.getByRole('button', { name, exact: typeof name === 'string' })
const toolbar = () => page.getByRole('toolbar', { name: 'Selected lines' })
const typed = async () => (await page.locator('.log-chat .xterm-rows').innerText().catch(() => '')).replace(/\u00a0/g, ' ')
const flood = (n, text) => {
  for (let i = 0; i < n; i++) box.podLog(STAGE_STORE, 'upload-worker-aa11-zzzzz', 'worker', Date.now(), `${text} ${i}`)
}
async function show(place) {
  await page.evaluate(path => localStorage.setItem('dominus.logs.live', JSON.stringify({ paths: [path], isSplit: false })), place.split('/').map(decodeURIComponent))
  await page.reload()
  await page.getByTestId('titlebar').waitFor()
  await t.nav('logs')
}
async function open(place) {
  await show(place)
  await page.locator('.log-line').first().waitFor()
}
async function moveTo(...path) {
  await button(/^Where/).click()
  await pops().getByRole('textbox').fill(path.join('/'))
  await page.keyboard.press('Enter')
}

before(async () => {
  t = await launch({
    prepare: w => {
      box = withLogs(w, { pace: '0.1' })
      long = addLong(box)
    },
  })
  ;({ page, d } = t)
  page.setDefaultTimeout(8000)
  flood(3, 'stage line')
})
after(async () => {
  for (const p of procs) p.kill('SIGKILL')
  await t?.close()
})
beforeEach(async () => {
  for (let i = 0; i < 3 && (await pops().count()); i++) await page.keyboard.press('Escape')
})

test('earlier lines that arrive after a change of service stay out of the new one', async () => {
  for (let i = 0; i < 40; i++) box.podLog(STAGE_STORE, 'upload-worker-aa11-zzzzz', 'worker', Date.now() - 600_000 + i, `long ago ${i}`)
  flood(1100, 'filler')
  await open(STAGE_WORKER)
  await line('filler 1099').waitFor()
  await page.locator('.vlist').evaluate(el => el.scrollTo(0, 0))
  box.cluster(c => void (c.slowReads = 1500))
  const earlier = await t.heard('&before=')
  await button('Show older lines').click()
  await moveTo(PROD, 'petstore', 'petstore-api')
  await line('GET /v1/renders').first().waitFor()
  box.cluster(c => void (c.slowReads = 0))
  await until('the older lines to come back', async () => (await t.heard('&before=')) > earlier)
  await t.painted()
  await page.locator('.vlist').evaluate(el => el.scrollTo(0, 0))
  assert.deepEqual([await line('long ago').count(), await line('stage line').count()], [0, 0])
})

test('a place that is refused says so, and does not read for ever', async () => {
  await open(STORE_WORKER)
  await moveTo(PROD, 'Pet_Store', 'x')
  await page.getByRole('alert').waitFor()
  assert.equal(await page.getByText('Reading the logs…').count(), 0)
})

test('a comment being written keeps its words and its place while lines stream past', async () => {
  await open(STAGE_WORKER)
  await page.locator('.log-line').last().locator('.log-text').click()
  await toolbar().getByRole('button', { name: 'Comment' }).click()
  const text = page.getByRole('textbox', { name: 'Comment on these lines' })
  await text.fill('half a thought')
  const tall = () => page.locator('.vlist').evaluate(el => el.scrollHeight)
  const was = await tall()
  flood(400, 'passing')
  await until('the lines to stream past', async () => (await tall()) >= was + 399 * 20)
  assert.equal(await text.inputValue(), 'half a thought')
  await button('Follow new lines').click()
  await line('passing 399').waitFor()
})

test('leaving a comment or a reply that is not sent asks first, and so does another service', async () => {
  await open(STAGE_WORKER)
  await page.locator('.log-line').last().locator('.log-text').click()
  await toolbar().getByRole('button', { name: 'Comment' }).click()
  const text = page.getByRole('textbox', { name: 'Comment on these lines' })
  await text.fill('half a comment')
  await t.nav('board')
  assert.equal(await t.answer(false), 'Leave without sending your comment?')
  await page.keyboard.press('Control+k')
  await page.getByRole('textbox', { name: 'Search or run' }).fill('board')
  await page.getByRole('option', { name: /^Board/ }).waitFor()
  await page.keyboard.press('Enter')
  assert.equal(await t.answer(false), 'Leave without sending your comment?')
  await moveTo(PROD, 'petstore', 'petstore-api')
  assert.equal(await t.answer(false), 'Leave without sending your comment?')
  assert.equal(await text.inputValue(), 'half a comment')
  await page.keyboard.press('Escape')
  await moveTo(PROD, 'petstore', 'petstore-api')
  await t.answer()
  await line('GET /v1/renders').first().waitFor()
  await t.nav('board')
  await page.locator('nav[aria-label=Dominus] [data-screen=board][aria-current=page]').waitFor()
})

test('what a watcher should watch is there again after a click beside it, and on the Watchers page', async () => {
  await open(STAGE_WORKER)
  const watch = page.getByPlaceholder('What should I watch?')
  const add = button('Add a watcher')
  await add.click()
  await watch.fill('Tell me if uploads stall')
  await page.locator('.log-lines').click({ position: { x: 5, y: 5 } })
  await watch.waitFor({ state: 'detached' })
  await add.click()
  assert.equal(await watch.inputValue(), 'Tell me if uploads stall')
  await page.keyboard.press('Escape')
  await page.getByRole('tab', { name: /^Watchers/ }).click()
  assert.equal(await watch.inputValue(), 'Tell me if uploads stall')
  await watch.fill('')
})

test('a comment that its filter hides does not take the toolbar away', async () => {
  await open(STORE_WORKER)
  await line('TimeoutError').locator('.log-text').click({ position: { x: 20, y: 10 } })
  await toolbar().getByRole('button', { name: 'Comment' }).click()
  await page.getByRole('textbox', { name: 'Comment on these lines' }).waitFor()
  await page.getByRole('textbox', { name: 'Filter these logs' }).fill('heartbeat')
  await line('heartbeat').first().locator('.log-text').click()
  await toolbar().waitFor()
})

test('a half-written comment that a filter hides stays when you press Comment again, and asks before another takes its place', async () => {
  await open(STORE_WORKER)
  const text = page.getByRole('textbox', { name: 'Comment on these lines' })
  const filter = page.getByRole('textbox', { name: 'Filter these logs' })
  const comment = () => toolbar().getByRole('button', { name: 'Comment' }).click()
  await line('TimeoutError').locator('.log-text').click({ position: { x: 20, y: 10 } })
  await comment()
  await text.fill('half a comment')
  await filter.fill('heartbeat')
  await text.waitFor({ state: 'detached' })
  await comment()
  await t.settled()
  await filter.fill('')
  assert.equal(await text.inputValue(), 'half a comment')
  await filter.fill('heartbeat')
  await line('heartbeat').first().locator('.log-text').click()
  await button('Clear selection').click()
  await line('heartbeat').first().locator('.log-text').click()
  await comment()
  assert.equal(await t.answer(false), 'Leave without sending your comment?')
  await filter.fill('')
  assert.equal(await text.inputValue(), 'half a comment')
  await filter.fill('heartbeat')
  await comment()
  await t.answer()
  await until('an empty comment on the other line', async () => (await text.count()) === 1 && (await text.inputValue()) === '')
  await page.keyboard.press('Escape')
})

test('downloaded lines hold their stack traces', async () => {
  await open(STORE_WORKER)
  await page.evaluate(() => {
    const make = URL.createObjectURL
    URL.createObjectURL = blob => {
      void blob.text().then(x => (window.saved = x))
      return make(new Blob([]))
    }
    HTMLAnchorElement.prototype.click = () => {}
  })
  await button('More').click()
  await button('Download these lines', pops()).click()
  const text = await until('the file', () => page.evaluate(() => window.saved))
  assert.match(text, /TimeoutError/)
  assert.match(text, /at step3/)
})

test('picked lines go to the chat of the environment they are from, wherever the user is by then', async () => {
  await open(STORE_WORKER)
  await line('TimeoutError').locator('.log-text').click({ position: { x: 20, y: 10 } })
  await toolbar().getByRole('button', { name: 'Ask' }).click()
  await moveTo(STAGE, 'petstore', 'upload-worker')
  await line('passing').first().waitFor()
  await until('the prod chat', async () => (await d.get('/v1/logs/chats')).body.chats.some(c => c.id === PROD && c.agentId), 20000)
  await button('Start the chat').click()
  await until('the stage chat', async () => (await d.get('/v1/logs/chats')).body.chats.some(c => c.id === STAGE && c.agentId), 20000)
  await line('passing').first().locator('.log-text').click()
  await toolbar().getByRole('button', { name: 'Ask' }).click()
  await until('the stage line in the stage chat', async () => /#k\d+/.test(await typed()), 20000)
  await moveTo(PROD, 'petstore', 'upload-worker')
  await until('them in the prod chat', async () => /\[7 lines · p8mbb .* #k\d+\]/.test(await typed()), 20000)
  await moveTo(STAGE, 'petstore', 'upload-worker')
  await line('passing').first().waitFor()
  await until('the stage chat drawn again', async () => /#k\d+/.test(await typed()), 20000)
  assert.doesNotMatch(await typed(), /p8mbb/, 'nothing of prod in the stage chat')
})

let chat
test('a comment sent while leaving the screen is still sent', async () => {
  chat = await asAgent(t.w, d, (await d.get('/v1/logs/chats')).body.chats.find(c => c.id === PROD).jobId)
  procs.push(chat.proc)
  await open(STORE_WORKER)
  await line('worker killed').locator('.log-text').click()
  await toolbar().getByRole('button', { name: 'Comment' }).click()
  await page.getByRole('textbox', { name: 'Comment on these lines' }).fill('Was this the limit?')
  await page.keyboard.press('Enter')
  await t.nav('board')
  await until('it to be saved', async () => (await d.get('/v1/logs/comments')).body.comments.length === 1)
  await t.nav('logs')
  await until('it in the chat', async () => /\[comment c\d+ .*Was this the limit\?/s.test(await typed()), 20000)
})

test('Enter twice sends a reply once', async () => {
  const { id } = (await d.get('/v1/logs/comments')).body.comments[0]
  await d.call('PATCH', `/v1/logs/comments/${id}`, { answer: 'Yes.' }, chat.headers)
  const card = page.locator(`[data-comment=${id}]`).first()
  await card.getByRole('button', { name: 'Reply' }).click()
  const box_ = card.getByRole('textbox', { name: 'Reply' })
  await box_.fill('thanks')
  await box_.evaluate(el => {
    for (let i = 0; i < 2; i++) el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })
  await card.getByText('thanks').waitFor()
  await t.settled()
  const thread = (await d.get('/v1/logs/comments')).body.comments[0].thread.map(s => s.text)
  assert.deepEqual(thread, ['Was this the limit?', 'Yes.', 'thanks'])
})

test('what you write on while a comment or a reply is being sent stays', async () => {
  await open(STORE_WORKER)
  const writesOn = async (box_, release) => {
    await box_.fill('First part')
    await page.keyboard.press('Enter')
    await release.isHeld()
    await box_.fill('First part, and more')
    await release()
    await t.settled()
    assert.equal(await box_.inputValue(), 'First part, and more')
    await box_.fill('')
  }
  await line('worker killed').first().locator('.log-text').click()
  await toolbar().getByRole('button', { name: 'Comment' }).click()
  await writesOn(page.getByRole('textbox', { name: 'Comment on these lines' }), await t.holdReplies('/v1/logs/comments', 'POST'))
  await page.keyboard.press('Escape')
  const { id } = (await d.get('/v1/logs/comments')).body.comments.find(c => c.thread[0].text === 'First part')
  const card = page.locator(`[data-comment=${id}]`).first()
  await card.getByRole('button', { name: 'Reply' }).click()
  await writesOn(card.getByRole('textbox', { name: 'Reply' }), await t.holdReplies(`/v1/logs/comments/${id}`, 'PATCH'))
})

test('lines the chat can’t take yet say so once, wait, and go when it can', async () => {
  const calls = () => t.app.evaluate(() => globalThis.typedElsewhere)
  await t.app.evaluate(({ ipcMain }) => {
    globalThis.typedElsewhere = []
    globalThis.typedOnce = 0
    globalThis.whyNotTyped = 'it has no terminal open'
    globalThis.realType = ipcMain._invokeHandlers.get('terminals:type')
    ipcMain._invokeHandlers.set('terminals:type', async (_e, _id, text) => {
      globalThis.typedElsewhere.push(text)
      if (!globalThis.whyNotTyped) globalThis.typedOnce++
      return globalThis.whyNotTyped
    })
  })
  const popped = t.app.waitForEvent('window')
  await page.evaluate(id => window.dominus.win.popOut({ kind: 'agent', id }), chat.agent.id)
  try {
    await open(STORE_WORKER)
    await line('worker killed').locator('.log-text').click()
    await toolbar().getByRole('button', { name: 'Ask' }).click()
    await until('the reason', async () => /Couldn’t send that to prod-1 logs yet, so it waits: it has no terminal open/.test(await t.toast().innerText()))
    await t.toast().waitFor({ state: 'detached' })
    const tried = (await calls()).length
    await until('two more tries', async () => (await calls()).length >= tried + 2, 20000)
    assert.equal(await t.toast().filter({ hasText: 'Couldn’t send that' }).count(), 0)
    await t.app.evaluate(() => void (globalThis.whyNotTyped = ''))
    const went = () => t.app.evaluate(() => globalThis.typedOnce)
    await until('it to go', went, 20000)
    await t.settled()
    assert.equal(await went(), 1)
  } finally {
    await (await popped).close()
    await t.app.evaluate(({ ipcMain }) => void ipcMain._invokeHandlers.set('terminals:type', globalThis.realType))
  }
})

test('in the Chat view, a comment the chat refuses waits and goes when it can, and one left typed there is never sent again', async () => {
  await t.app.evaluate(({ ipcMain }) => {
    const real = ipcMain._invokeHandlers.get('api:call')
    globalThis.realCall = real
    globalThis.chatSends = []
    globalThis.chatSays = { isOk: false, message: 'Its terminal shows a menu. Finish there first.', isTyped: false, isMenu: false }
    ipcMain._invokeHandlers.set('api:call', async (e, method, path, body, ...rest) => {
      if (method !== 'POST' || !/^\/v1\/agents\/[^/]+\/chat$/.test(path)) return real(e, method, path, body, ...rest)
      globalThis.chatSends.push(body.text)
      return { status: 200, type: 'application/json', body: globalThis.chatSays }
    })
  })
  const says = more => t.app.evaluate((_, o) => void Object.assign(globalThis.chatSays, o), more)
  const sends = text => t.app.evaluate((_, part) => globalThis.chatSends.filter(x => x.includes(part)).length, text)
  const comment = async text => {
    await line('worker killed').first().locator('.log-text').click()
    await toolbar().getByRole('button', { name: 'Comment' }).click()
    await page.getByRole('textbox', { name: 'Comment on these lines' }).fill(text)
    await page.keyboard.press('Enter')
  }
  await d.call('PATCH', '/v1/settings', { 'general.agentView': 'chat' })
  try {
    await open(STORE_WORKER)
    await comment('Is it the pool?')
    await until('the reason', async () => /so it waits: Its terminal shows a menu/.test(await t.toast().innerText()))
    await until('another try', async () => (await sends('Is it the pool?')) >= 2, 20000)
    await says({ isOk: true, message: '' })
    const card = page.locator('[data-comment]').filter({ hasText: 'Is it the pool?' })
    await card.getByText(/^(Waiting for an answer…|No answer yet\.)$/).waitFor({ timeout: 20000 })
    const tries = await sends('Is it the pool?')
    await says({ isOk: false, message: 'It’s typed in the agent’s terminal but not sent. Finish it there.', isTyped: true })
    await comment('Left half way?')
    await until('where it is', async () => /before you send that again: It’s typed in the agent’s terminal/.test(await t.toast().innerText()))
    await says({ isOk: true, message: '', isTyped: false })
    await comment('And after that?')
    await until('the one after it', async () => (await sends('And after that?')) === 1, 20000)
    await t.settled()
    assert.deepEqual([await sends('Is it the pool?'), await sends('Left half way?')], [tries, 1])
  } finally {
    await t.app.evaluate(({ ipcMain }) => void ipcMain._invokeHandlers.set('api:call', globalThis.realCall))
    await d.call('PATCH', '/v1/settings', { 'general.agentView': 'terminal' })
  }
})

test('the logs chat’s own terminal stays open through a /clear', async () => {
  const file = join(t.w.box.claude, 'sessions', `${chat.agent.id}.json`)
  const was = readFileSync(file, 'utf8')
  await t.app.evaluate(({ ipcMain }) => {
    const real = ipcMain._invokeHandlers.get('api:call')
    globalThis.realCall = real
    ipcMain._invokeHandlers.set('api:call', async (e, method, path, ...rest) => {
      if (method !== 'POST' || !/^\/v1\/agents\/[^/]+\/chat$/.test(path)) return real(e, method, path, ...rest)
      return { status: 200, type: 'application/json', body: { isOk: false, message: 'Its terminal shows a menu. Finish there first.', isTyped: false, isMenu: false } }
    })
  })
  await d.call('PATCH', '/v1/settings', { 'general.agentView': 'chat' })
  try {
    await open(STORE_WORKER)
    const inChat = page.getByTestId('chat')
    if (!(await inChat.isVisible())) await button(/^Open .* logs$/).click()
    const message = inChat.getByRole('textbox', { name: /^Message/ })
    await message.fill('Why is it slow?')
    await message.press('Enter')
    await inChat.getByRole('button', { name: 'Open terminal' }).click()
    await button('Back to chat').waitFor()
    const { id, pid } = chat.agent
    writeFileSync(file, JSON.stringify({ ...JSON.parse(was), pid, sessionId: 's-logs-cleared' }))
    await until('the agent under its new id', async () => (await d.get('/v1/snapshot')).body.agents.some(a => a.id === 's-logs-cleared' && a.formerIds?.includes(id)))
    await stays('the terminal', async () => (await button('Back to chat').count()) === 1, 3000)
  } finally {
    writeFileSync(file, was)
    await t.app.evaluate(({ ipcMain }) => void ipcMain._invokeHandlers.set('api:call', globalThis.realCall))
    await d.call('PATCH', '/v1/settings', { 'general.agentView': 'terminal' })
  }
})

let watcher
test('starting a watcher does not pull the user back from another screen', async () => {
  await t.nav('logs')
  await page.getByRole('tab', { name: /^Watchers/ }).click()
  await page.getByPlaceholder('What should I watch?').fill('Tell me if payments break')
  await button('Add watcher').click()
  await t.nav('board')
  const found = await until('the watcher', async () => (await d.get('/v1/watchers')).body.watchers[0]?.jobId && (await d.get('/v1/watchers')).body.watchers[0], 20000)
  await t.settled()
  assert.equal(await page.locator('[data-screen=board]').getAttribute('aria-current'), 'page')
  watcher = await asAgent(t.w, d, found.jobId)
  procs.push(watcher.proc)
})

test('Open in Logs reaches a line inside a folded trace, and the right service when a report has no line', async () => {
  const report = body => d.call('POST', '/v1/reports', { kind: 'needs_you', why: 'because', ...body }, watcher.headers)
  await d.call('PATCH', '/v1/watchers/me', { reads: [STORE_WORKER] }, watcher.headers)
  const { lines } = (await d.get(`/v1/logs/search?place=${encodeURIComponent(STORE_WORKER)}&q=step3`)).body
  assert.equal((await report({ title: 'Deep in a trace', lines: [lines[0].ref] })).status, 201)
  assert.equal((await report({ title: 'No line for this', services: [STORE_API] })).status, 201)
  await t.nav('logs')
  await page.getByRole('tab', { name: /^Watchers/ }).click()
  await button(/^Overview/).click()
  await page.getByRole('article', { name: 'Deep in a trace' }).getByRole('button', { name: 'Open in Logs' }).click()
  await line('TimeoutError').waitFor()
  await until('it in sight', () => line('TimeoutError').evaluate(el => el.getBoundingClientRect().top > 80 && el.getBoundingClientRect().bottom < innerHeight))
  await page.getByRole('tab', { name: /^Watchers/ }).click()
  await button(/^Overview/).click()
  await page.getByRole('article', { name: 'No line for this' }).getByRole('button', { name: 'Open in Logs' }).click()
  await line('GET /v1/renders').first().waitFor()
})

test('a report open in front of the user is marked seen after every update, however many there were', async () => {
  const made = await d.call('POST', '/v1/reports', { kind: 'worth_knowing', title: 'Slow for an hour', why: 'because' }, watcher.headers)
  assert.equal(made.status, 201)
  const { id, watcherId } = made.body
  const tell = async n => assert.equal((await d.call('POST', `/v1/reports/${id}/updates`, { news: `Still slow ${n}` }, watcher.headers)).status, 201)
  const isSeen = async () => (await d.get('/v1/watchers')).body.reports.find(r => r.id === id).isSeen
  await Promise.all(Array.from({ length: 19 }, (_, i) => tell(i + 1)))
  await tell(20)
  const { name } = (await d.get('/v1/watchers')).body.watchers.find(w => w.id === watcherId)
  await page.getByRole('tab', { name: /^Watchers/ }).click()
  await page.locator('.log-side').getByRole('button', { name: new RegExp(`^${name}`) }).first().click()
  await page.getByText('Still slow 20').first().waitFor()
  await until('it to be seen', isSeen)
  await tell(21)
  await page.getByText('Still slow 21').first().waitFor()
  await until('the newest update to be seen', isSeen)
})

test('in a narrow window, a level hidden behind “…” opens its own menu', async () => {
  await t.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(960, 700))
  await until('a narrow window', () => page.evaluate(() => innerWidth === 960))
  await open(long)
  await page.getByRole('button', { name: /^Levels in between/ }).click()
  await pops().getByRole('button', { name: /Namespace/ }).click()
  await page.getByRole('dialog', { name: 'Choose a namespace' }).or(pops().getByRole('textbox', { name: /Filter namespaces/ })).first().waitFor()
  await page.keyboard.press('Escape')
  await t.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900))
})

test('a comment being written stays when a second stream opens beside it', async () => {
  await open(STORE_WORKER)
  await line('TimeoutError').locator('.log-text').click({ position: { x: 20, y: 10 } })
  await toolbar().getByRole('button', { name: 'Comment' }).click()
  await page.getByRole('textbox', { name: 'Comment on these lines' }).fill('keep me')
  await page.getByRole('button', { name: 'Open a second stream beside this one' }).click()
  await page.getByRole('heading', { name: 'Choose the second stream' }).waitFor()
  await t.settled()
  assert.equal(await page.getByRole('textbox', { name: 'Comment on these lines' }).inputValue(), 'keep me')
  await button('Cancel').click()
  await page.getByRole('button', { name: 'Close the right stream' }).click()
})

test('+ on the Overview keeps what was typed in the watch box', async () => {
  await page.getByRole('tab', { name: /^Watchers/ }).click()
  await button(/^Overview/).click()
  const box_ = page.getByPlaceholder('What should I watch?')
  await box_.fill('half typed')
  await button('Add a watcher').click()
  assert.equal(await box_.inputValue(), 'half typed')
  await until('the box to have focus', () => box_.evaluate(el => el === document.activeElement))
  await box_.fill('')
})

test('Open in Logs for a report without lines clears the filter it would hide behind', async () => {
  await open(STORE_WORKER)
  await page.getByRole('textbox', { name: 'Filter these logs' }).fill('nothing-matches-this')
  await page.getByRole('tab', { name: /^Watchers/ }).click()
  await button(/^Overview/).click()
  await page.getByRole('article', { name: 'No line for this' }).getByRole('button', { name: 'Open in Logs' }).click()
  await line('GET /v1/renders').first().waitFor()
  assert.equal(await page.getByRole('textbox', { name: 'Filter these logs' }).inputValue(), '')
})

test('a saved view that can’t be read starts fresh and says so', async () => {
  await page.evaluate(() => localStorage.setItem('dominus.logs.live', '{'))
  await page.reload()
  await page.getByTestId('titlebar').waitFor()
  await t.nav('logs')
  await until('the reason', async () => /Couldn’t read your saved Logs view, so it starts fresh/.test(await t.toast().innerText()))
  await page.getByRole('heading', { name: 'Where are the logs?' }).waitFor()
})

test('a line sent here a second time is shown again', async () => {
  await open(STAGE_WORKER)
  const { lines } = (await d.get(`/v1/logs/search?place=${encodeURIComponent(STAGE_WORKER)}&q=${encodeURIComponent('"passing 20"')}`)).body
  const { at, ref } = lines[0]
  const id = JSON.stringify([STAGE_WORKER.split('/'), { kind: 'line', at, ref }])
  const isInSight = () => page.evaluate(r => {
    const box = document.querySelector(`[data-ref="${r}"]`)?.getBoundingClientRect()
    return box !== undefined && box.top > 80 && box.bottom < innerHeight
  }, ref)
  const showIt = async time => {
    await page.evaluate(route => window.dominus.win.showMain(route), { screen: 'logs', tab: 'live', id })
    await until(`the line to be in sight the ${time} time`, isInSight)
  }
  await showIt('first')
  await button('Follow new lines').click()
  await until('the newest lines', async () => !(await isInSight()))
  await showIt('second')
})

test('while Ask starts the chat, the same lines are not asked twice and newly picked ones stay', async () => {
  await open('local/petstore/worker')
  const release = await t.holdReplies('/v1/logs/chats?wait=true', 'POST')
  const ask = toolbar().getByRole('button', { name: 'Ask' })
  await line('ConnectionResetError').locator('.log-text').click()
  await ask.click()
  await release.isHeld()
  assert.equal(await ask.isDisabled(), true)
  await line('heartbeat').first().locator('.log-text').click()
  assert.equal(await ask.isDisabled(), false)
  await release()
  await until('the tag at the prompt', async () => /\[1 line · .* #k\d+\]/.test(await typed()), 20000)
  await t.settled()
  assert.match(await toolbar().innerText(), /^1 line\b/)
  assert.equal(await line('heartbeat').first().getByRole('button', { name: 'Select this line' }).getAttribute('aria-pressed'), 'true')
})

test('a time range that could not be read is read again on a click, and once dominusd is back', async () => {
  await open(STORE_API)
  const shown = () => page.locator('.log-line').first()
  const pickHour = async () => {
    await button(/^Time/).click()
    await pops().getByRole('menuitemradio', { name: /^Last hour/ }).click()
  }
  await t.failOnce('GET', '/v1/logs/search')
  await pickHour()
  await page.getByRole('alert').filter({ hasText: 'socket hang up' }).waitFor()
  await page.getByRole('alert').getByRole('button', { name: 'Try again' }).click()
  await shown().waitFor()
  assert.equal(await page.getByRole('alert').count(), 0)

  await t.failOnce('GET', '/v1/logs/search')
  await pickHour()
  await page.getByRole('alert').filter({ hasText: 'socket hang up' }).waitFor()
  await t.app.evaluate(({ BrowserWindow }) => {
    for (const isUp of [false, true]) for (const w of BrowserWindow.getAllWindows()) w.webContents.send('api:event', { type: 'connection', data: { isUp } })
  })
  await shown().waitFor()
})

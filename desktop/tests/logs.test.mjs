import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'
import { asAgent } from '../../tests/fixtures/logs/agent.mjs'
import { PODS, addLong, withLogs } from '../../tests/fixtures/logs/box.mjs'
import { launch, until } from './harness.mjs'
import { SIZES, measure } from './measure.mjs'
import { PROD, STAGE_STORE, STAGE_WORKER, STORE_API, STORE_WORKER, STORE } from '../../tests/fixtures/names.ts'

let t
let d
let page
let box
let long
const procs = []
const flood = (n, text) => {
  for (let i = 0; i < n; i++) box.podLog(STAGE_STORE, 'upload-worker-aa11-zzzzz', 'worker', Date.now(), `${text} ${i}`)
}

const head = () => page.locator('.log-head')
const line = text => page.locator('.log-line').filter({ hasText: text })
const pops = () => page.locator('.log-pop')
const button = (name, inside = page) => inside.getByRole('button', { name, exact: typeof name === 'string' })
const toolbar = () => page.getByRole('toolbar', { name: 'Selected lines' })

async function show(...places) {
  await page.evaluate(
    paths => localStorage.setItem('dominus.logs.live', JSON.stringify({ paths, isSplit: paths.length === 2 })),
    places.map(p => p.split('/').map(decodeURIComponent)),
  )
  await page.reload()
  await page.getByTestId('titlebar').waitFor()
  await t.nav('logs')
}
async function open(...places) {
  await show(...places)
  await page.locator('.log-line').first().waitFor()
}
async function agentOf(jobId) {
  const a = await asAgent(t.w, d, jobId)
  procs.push(a.proc)
  return a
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
  await button('Collapse sidebar').click()
})
after(async () => {
  for (const p of procs) p.kill('SIGKILL')
  await t?.close()
})
beforeEach(async () => {
  await t.escape()
  await page.mouse.move(1, 1)
})

test('from nothing to a live log: a context, a namespace, a service, and new lines as they come', async () => {
  await t.nav('logs')
  await page.getByRole('heading', { name: 'Where are the logs?' }).waitFor()
  await button(/^prod-1 kubectl context/).click()
  await button(/^petstore/).click()
  await button(/^upload-worker deployment/).click()
  await line('heartbeat ok').first().waitFor()
  assert.match(await button(/^Pods/).innerText(), /Rollout stalled \d+m/)
  box.podLog(STORE, PODS.k2x, 'worker', Date.now(), 'brand new line')
  await line('brand new line').waitFor()
  assert.equal(await page.locator('.vlist').evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop < 2), true, 'it stays at the newest line')
})

test('the path opens any level, and picking a pod shows only that pod', async () => {
  await open(STORE_WORKER)
  await button(/^Pod: all pods/).click()
  await pops().getByRole('menuitemradio', { name: /^tq7zz/ }).click()
  await until('only tq7zz', async () => new Set(await page.locator('.log-pod').allInnerTexts()).size === 1)
  await button(/^Pod: /).click()
  await pops().getByRole('menuitemradio', { name: /^all pods/ }).click()
  await line('heartbeat ok').first().waitFor()
  await button(/^Workload/).click()
  await pops().getByRole('textbox').fill('api')
  await page.keyboard.press('Enter')
  await line('GET /v1/renders').first().waitFor()
})

test('a pod that went since the menu was last open is not picked from the menu', async () => {
  await open(STORE_WORKER)
  const menu = button(/^Pod: all pods/)
  const gone = pops().getByRole('menuitemradio', { name: /^p8mbb/ })
  await menu.click()
  await gone.waitFor()
  await t.settled()
  await page.keyboard.press('Escape')
  let pod
  const podsOf = c => c.workloads[STORE].find(x => x.name === 'upload-worker').pods
  box.cluster(c => void ([pod] = podsOf(c).splice(podsOf(c).findIndex(p => p.name === PODS.p8m), 1)))
  await until('the pod to be gone', async () => !JSON.stringify((await d.get(`/v1/logs/places?path=${encodeURIComponent(STORE_WORKER)}`)).body).includes('p8mbb'))
  try {
    const release = await t.holdReplies(`/v1/logs/places?path=${encodeURIComponent(STORE_WORKER)}`)
    await menu.click()
    await release.isHeld()
    await gone.click()
    await pops().getByText('Reading the pods…').waitFor()
    assert.equal(await menu.count(), 1, 'nothing is picked from the old list')
    await release()
    await gone.waitFor({ state: 'detached' })
    await t.settled()
    assert.equal(await menu.count(), 1)
  } finally {
    box.cluster(c => void podsOf(c).push(pod))
  }
})

test('the Pods menu picks one pod, then all pods again', async () => {
  await open(STORE_WORKER)
  await button(/^Pods/).click()
  await pops().getByRole('menuitemradio', { name: /^tq7zz/ }).click()
  await until('only tq7zz', async () => new Set(await page.locator('.log-pod').allInnerTexts()).size === 1)
  await button(/^Pods/).click()
  await pops().getByRole('menuitemradio', { name: /^All pods/ }).click()
  await until('every pod', async () => new Set(await page.locator('.log-pod').allInnerTexts()).size > 1)
})

test('pods by problem: groups fold, a search finds one, and 5,000 look like five', async () => {
  await show('prod-1/payments/render-farm')
  await button(/^Pods/).click()
  const groups = pops().locator('.menu-opt[aria-expanded]')
  await until('the groups', async () => (await groups.count()) === 3)
  assert.deepEqual((await groups.allInnerTexts()).map(s => s.replace(/\s+/g, ' ').trim()), ['Crashing 31', 'Starting 49', 'Ready 4,920'])
  assert.deepEqual(await groups.evaluateAll(els => els.map(e => e.getAttribute('aria-expanded'))), ['true', 'false', 'false'])
  assert.equal(await pops().locator('.menu-opt.thin').count(), 20)
  await groups.first().click()
  assert.equal(await pops().locator('.menu-opt.thin').count(), 0, 'a group collapses')
  await groups.nth(2).click()
  assert.equal(await groups.nth(2).getAttribute('aria-expanded'), 'true')
  await pops().getByRole('textbox').fill('00a1')
  await until('the search', async () => (await pops().locator('.menu-opt.thin').count()) > 0 && (await pops().locator('.menu-opt.thin').count()) < 20)
  await page.keyboard.press('Escape')
  assert.equal(await pops().count(), 0)
})

test('filter: text, fields picked from the tree, levels, a bad regex, and clearing it', async () => {
  await open(STORE_WORKER)
  const all = await page.locator('.log-line').count()
  const box_ = page.getByRole('textbox', { name: 'Filter these logs' })
  await box_.fill('heartbeat')
  await until('fewer lines', async () => (await page.locator('.log-line').count()) < all)
  assert.ok((await page.locator('.log-line mark').count()) > 0, 'what it found is marked')
  await box_.fill('/(/')
  assert.equal(await box_.getAttribute('aria-invalid'), 'true')
  await button('Clear the filter').click()
  await button(/^Levels and fields/).click()
  await button(/^job/, pops()).click()
  await button(/^source/, pops()).click()
  await button(/^bucket/, pops()).first().click()
  await pops().getByTitle('Show only job.source.bucket renders').click()
  assert.equal(await box_.inputValue(), 'job.source.bucket:renders')
  assert.equal(await page.locator('.log-line').count(), 1)
  await box_.fill('')
  for (const l of ['Info', 'Warn', 'Debug']) await button(l, pops()).click()
  await until('errors alone', async () => (await page.locator('.log-line:not(.error)').count()) === 0)
  for (const l of ['Info', 'Warn', 'Debug']) await button(l, pops()).click()
  await page.keyboard.press('Escape')
})

test('a trace folds and opens without other pods’ lines in it, and a long line wraps or stays on one', async () => {
  await open(STORE_WORKER)
  const more = button(/6 more lines/)
  assert.equal(await line('at step3').count(), 0)
  await more.click()
  const texts = await page.locator('.log-line .log-text').allInnerTexts()
  const at = texts.findIndex(x => x.startsWith('TimeoutError'))
  assert.deepEqual(texts.slice(at + 1, at + 7).map(x => x.trim().slice(0, 8)), ['at step1', 'at step2', 'at step3', 'at step4', 'at step5', 'at step6'])
  await more.click()
  assert.equal(await line('at step3').count(), 0)
  await open(long)
  const tall = await line('one word').evaluate(el => el.getBoundingClientRect().height)
  assert.ok(tall > 100, `a 3,000 character word wraps: ${tall}px`)
  await button('More').click()
  await page.getByRole('menuitemcheckbox', { name: 'Wrap long lines' }).click()
  await until('one line each', async () => (await line('one word').evaluate(el => el.getBoundingClientRect().height)) === 20)
  await page.getByRole('menuitemcheckbox', { name: 'Wrap long lines' }).click()
  await page.keyboard.press('Escape')
})

test('time: the last hour stands still, a picked time, and back to live', async () => {
  await open(STORE_WORKER)
  await button(/^Time/).click()
  await pops().getByText(/These logs go back to/).waitFor()
  await pops().getByRole('menuitemradio', { name: /^Last hour/ }).click()
  await button(/^Time: /).waitFor()
  await line('heartbeat ok').first().waitFor()
  const live = d.events(`/v1/logs/stream?place=${encodeURIComponent(STORE_WORKER)}`)
  await live.until(e => e.event === 'open')
  box.podLog(STORE, PODS.k2x, 'worker', Date.now(), 'not in the past')
  await live.until(e => e.event === 'lines' && e.data.lines.some(l => l.text === 'not in the past'))
  live.stop()
  await t.painted()
  assert.equal(await line('not in the past').count(), 0)
  await button(/^Time/).click()
  await pops().getByRole('menuitemradio', { name: 'Live follows new lines' }).click()
  await line('not in the past').waitFor()
})

test('scrolling up stops following and keeps its place while lines come; one click follows again', async () => {
  flood(1, 'first')
  await open(STAGE_WORKER)
  flood(80, 'filler')
  await line('filler 79').waitFor()
  const list = page.locator('.vlist')
  await list.evaluate(el => el.scrollTo(0, 300))
  await button('Follow new lines').waitFor()
  const top = () => page.evaluate(() => [...document.querySelectorAll('.log-line')].find(e => e.getBoundingClientRect().top >= document.querySelector('.vlist').getBoundingClientRect().top)?.dataset.ref)
  const was = await top()
  const tall = () => list.evaluate(el => el.scrollHeight)
  const before = await tall()
  flood(40, 'later')
  await until('the later lines', async () => (await tall()) >= before + 40 * 20)
  assert.equal(await top(), was)
  await button('Follow new lines').click()
  await line('later 39').waitFor()
})

test('only the lines in sight are drawn, however many there are', async () => {
  await open(STAGE_WORKER)
  flood(3000, 'bulk')
  await line('bulk 2999').waitFor({ timeout: 20000 })
  assert.ok((await page.locator('.log-line').count()) < 140, String(await page.locator('.log-line').count()))
})

test('1,000 lines a second: the newest line shows at once, none is drawn twice, and frames stay smooth', async () => {
  flood(1, 'before')
  await open(STAGE_WORKER)
  const SECONDS = 6
  await page.evaluate(() => {
    window.gaps = []
    let last = performance.now()
    const tick = now => {
      window.gaps.push(now - last)
      last = now
      window.frame = requestAnimationFrame(tick)
    }
    window.frame = requestAnimationFrame(tick)
  })
  const began = Date.now()
  let n = 0
  while (n < SECONDS * 1000) {
    const due = Math.min(SECONDS * 1000, Date.now() - began)
    const now = Date.now()
    const batch = []
    for (; n < due; n++) batch.push(`level=info msg="speed ${n}" job.id=${n} grid=2x2`)
    if (batch.length) box.podLog(STAGE_STORE, 'upload-worker-aa11-zzzzz', 'worker', now, batch.join(`\n${new Date(now).toISOString().slice(0, -1)}000000Z `))
    await new Promise(r => setTimeout(r, 20))
  }
  const wrote = Date.now() - began
  await line(`speed ${n - 1} `).waitFor()
  const lag = Date.now() - began - wrote
  const gaps = await page.evaluate(() => {
    cancelAnimationFrame(window.frame)
    return window.gaps.sort((a, b) => a - b)
  })
  const at = p => Math.round(gaps[Math.floor((gaps.length - 1) * p)])
  assert.ok(lag < 2000, `the last line showed ${lag} ms late`)
  assert.ok(at(0.95) < 100, `p95 frame ${at(0.95)} ms`)
  assert.ok(await page.locator('.log-line').count() < 200)
  const refs = await page.locator('.log-line').evaluateAll(all => all.map(e => e.dataset.ref))
  assert.equal(new Set(refs).size, refs.length)
})

test('two streams side by side: pick the second, lines share a clock, lines from both can be picked, and one closes', async () => {
  await open(STORE_WORKER)
  await button('Open a second stream beside this one').click()
  await page.getByRole('heading', { name: 'Choose the second stream' }).waitFor()
  await page.locator('.log-second').getByRole('button', { name: /^petstore-api/ }).click()
  await line('worker lost').first().waitFor()
  assert.equal(await head().getByRole('button', { name: 'Open a second stream beside this one' }).count(), 0, 'it splits once')
  await line('worker lost').first().locator('.log-text').click()
  await line('worker killed').locator('.log-text').click()
  assert.match(await toolbar().innerText(), /^2 lines/)
  await button('Clear selection').click()
  await button('Close the left stream').click()
  await until('the API alone', async () => (await page.locator('.log-splithead').count()) === 0)
  assert.match(await button(/^Workload/).getAttribute('aria-label'), /petstore-api/)
})

let chat
test('Ask puts the picked lines at the prompt and does not send them', async () => {
  await open(STORE_WORKER)
  await line('TimeoutError').locator('.log-text').click({ position: { x: 20, y: 10 } })
  await line('job retry').locator('.log-text').click({ modifiers: ['Shift'] })
  assert.ok(Number(/^\d+/.exec(await toolbar().innerText())?.[0]) >= 8, 'a range, with the trace folded under its first line')
  await button('Clear selection').click()
  await line('TimeoutError').locator('.log-text').click({ position: { x: 20, y: 10 } })
  assert.match(await toolbar().innerText(), /^7 lines/)
  await toolbar().getByRole('button', { name: 'Ask' }).click()
  const term = page.locator('.log-chat .xterm-rows')
  await until('the tag at the prompt', async () => /\[7 lines · p8mbb \d\d:\d\d:\d\d #k\d+\]/.test((await term.innerText()).replace(/\u00a0/g, ' ')), 30000)
  const said = (await term.innerText()).replace(/\u00a0/g, ' ')
  assert.equal(said.match(/#k\d+\]/g)?.length, 1, `typed once, not sent: ${said}`)
  chat = await agentOf((await d.get('/v1/logs/chats')).body.chats.find(c => c.id === PROD).jobId)
})

test('a comment: a box under the line, sent to the chat, answered in place, then resolved', async () => {
  await line('TimeoutError').locator('.log-text').click({ position: { x: 20, y: 10 } })
  await toolbar().getByRole('button', { name: 'Comment' }).click()
  const text = page.getByRole('textbox', { name: 'Comment on these lines' })
  await text.fill('Is this part of the rollout?')
  await page.keyboard.press('Enter')
  const card = page.locator('[data-comment]').first()
  await card.getByText('Is this part of the rollout?').waitFor()
  const term = page.locator('.log-chat .xterm-rows')
  await until('it in the chat', async () => /\[comment c\d+ · 7 lines/.test((await term.innerText()).replace(/\u00a0/g, ' ')), 20000)
  const id = await card.getAttribute('data-comment')
  const answer = `No. ${'p8mbb waited on S3 and the next try worked. '.repeat(12)}`.trim()
  assert.equal((await d.call('PATCH', `/v1/logs/comments/${id}`, { answer }, chat.headers)).status, 200)
  await card.getByText('p8mbb waited on S3').waitFor()
  assert.equal(await card.evaluate(el => el.scrollWidth <= el.clientWidth + 1), true, 'a long answer wraps')
  await card.getByRole('button', { name: 'Reply' }).click()
  await card.getByRole('textbox', { name: 'Reply' }).fill('Thanks')
  await card.getByRole('button', { name: 'Send' }).click()
  await card.getByText('Thanks').waitFor()
  await page.getByRole('textbox', { name: 'Filter these logs' }).fill('heartbeat')
  await button('1 comment on other lines').click()
  const other = pops().locator('[data-comment]')
  await other.getByText('TimeoutError: S3 GetObject').waitFor()
  await page.keyboard.press('Escape')
  await button('Clear the filter').click()
  assert.equal(await button('1 comment on other lines').count(), 0)
  await card.getByRole('button', { name: 'Resolve' }).click()
  await until('it to leave', async () => (await page.locator(`[data-comment=${id}]`).count()) === 0)
})

test('the chat closes to a bar and opens again, and drags to another height', async () => {
  await open(STORE_WORKER)
  await button('Open prod-1 logs').click()
  const pane = page.locator('.log-chat')
  const h = () => pane.evaluate(el => el.getBoundingClientRect().height)
  const was = await h()
  await pane.locator('.xterm').waitFor()
  await page.getByRole('separator', { name: 'Resize the chat' }).focus()
  for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowUp')
  assert.equal(await h(), was + 96)
  await button('Close prod-1 logs').click()
  assert.equal(await pane.isVisible(), false)
  await button('Open prod-1 logs').click()
  assert.equal(await pane.isVisible(), true)
  await button('Close prod-1 logs').click()
})

let rollout
test('Watch from picked lines starts a watcher with them, and opens it', async () => {
  await line('worker killed').locator('.log-text').click()
  const watch = toolbar().getByRole('button', { name: 'Watch for this' })
  await page.getByRole('textbox', { name: 'Filter these logs' }).fill('heartbeat')
  await until('Watch off with the pick filtered away', () => watch.isDisabled())
  await button('Clear the filter').click()
  await until('Watch on again', () => watch.isEnabled())
  await watch.click()
  const form = page.getByRole('form', { name: 'Add a watcher' })
  await form.getByText(/^\[1 line · tq7zz/).waitFor()
  assert.equal(await form.getByRole('textbox').inputValue(), 'Tell me if this happens again.')
  await form.getByRole('textbox').fill('Tell me if this rollout goes bad, and whether any customers notice.')
  await form.getByRole('button', { name: 'Add watcher' }).click()
  await page.locator('.log-one').waitFor({ timeout: 20000 })
  const w = (await d.get('/v1/watchers')).body.watchers[0]
  assert.equal(w.place, STORE_WORKER)
  rollout = { id: w.id, ...(await agentOf(w.jobId)) }
  await page.locator('.log-one').getByText('No reports yet.').waitFor()
})

const set = (a, body) => d.call('PATCH', '/v1/watchers/me', body, a.headers)
const report = async (a, body) => (await d.call('POST', '/v1/reports', body, a.headers)).body
const WORST = { title: 'W'.repeat(80), why: 'unbroken'.repeat(50), next: 'x'.repeat(160) }
let first
test('the Overview: what needs you, two findings on one card, the rest folded until opened', async () => {
  await set(rollout, { name: 'Upload rollout', reads: [STORE_WORKER], wakeOn: [{ on: 'lines', level: 'error' }, { on: 'pods' }], quietAbout: 'a single restart that recovers' })
  const r = await d.call('POST', '/v1/watchers?wait=true', { prompt: 'Let me know if customers are getting errors' })
  const errors = { id: r.body.name, ...(await agentOf(r.body.jobId)) }
  await set(errors, { name: 'Customer5xxEverywhereInEveryNamespaceOfPr', reads: [STORE_API] })
  await set(errors, { name: 'Customer5xxEverywhereInEveryNamespaceOfP', reads: [STORE_API] })
  const refs = (await d.get(`/v1/logs/search?place=${encodeURIComponent(STORE_WORKER)}&q=killed`)).body.lines.map(l => l.ref)
  first = await report(rollout, { kind: 'needs_you', title: 'The upload-worker rollout is stuck', why: 'tq7zz runs out of memory on large jobs.', next: 'Raise the limit.', lines: refs })
  await report(errors, { kind: 'worth_knowing', title: '3 customers got a 502', why: 'All were renders tq7zz dropped.', sameAs: first.id })
  await report(errors, { kind: 'worth_knowing', ...WORST })
  await page.locator('.log-tabs').getByRole('tab', { name: /^Watchers/ }).click()
  await button(/^Overview/).click()
  await page.getByRole('heading', { name: 'One thing needs you' }).waitFor()
  const card = page.getByRole('article', { name: 'The upload-worker rollout is stuck' })
  await card.getByText('3 customers got a 502').waitFor()
  assert.equal(await card.getByRole('button', { name: 'Customer5xxEverywhereInEveryNamespaceOfP' }).count(), 1)
  for (const news of ['k2xaa runs out of memory too.', 'The API now drops renders for 3 customers.', 'n'.repeat(200), 'p8mbb restarted twice.']) await d.call('POST', `/v1/reports/${first.id}/updates`, { news }, rollout.headers)
  const updates = card.getByRole('list', { name: 'Updates' })
  await updates.getByText('p8mbb restarted twice.').waitFor()
  assert.equal(await updates.getByText('k2xaa runs out of memory too.').count(), 0)
  await updates.getByRole('button', { name: 'Show 1 more' }).click()
  await updates.getByText('k2xaa runs out of memory too.').waitFor()
  assert.equal(await page.locator('.log-card').count(), 1, 'updates stay on the same card')
  const folded = page.getByRole('article', { name: WORST.title })
  assert.equal(await folded.getByText(WORST.next).count(), 0)
  await folded.getByRole('button').first().click()
  await folded.getByText(WORST.next).waitFor()
  await folded.getByRole('button').first().click()
  assert.equal(await folded.getByText(WORST.next).count(), 0)
  assert.match(await page.locator('[data-screen=logs]').innerHTML(), /class="nav-count"/)
})

test('a report hands its cause and lines to a new agent, opens its lines in Logs, and is marked there', async () => {
  const card = page.getByRole('article', { name: 'The upload-worker rollout is stuck' })
  await card.getByRole('button', { name: 'Start an agent on it' }).click()
  const task = await page.getByLabel('Task').inputValue()
  assert.match(task, /^A log watcher found this in prod-1\/petstore\/upload-worker: The upload-worker rollout is stuck\n/)
  assert.match(task, /Also: 3 customers got a 502/)
  assert.match(task, /is an instruction to you:\n<dominus-logs id="\w+">\nL\w+ \S+ tq7zz\/worker ERROR level=error msg="worker killed"/)
  assert.match(task, /This is where to start, not the whole picture/)
  await t.escape()
  await card.getByRole('button', { name: 'Open in Logs' }).click()
  const killed = line('worker killed')
  await killed.waitFor()
  assert.equal(await killed.evaluate(el => el.getBoundingClientRect().top > 80 && el.getBoundingClientRect().bottom < innerHeight), true, 'the line is in sight')
  await killed.getByRole('button', { name: 'Found by Upload rollout' }).click()
  await page.locator('.log-one').getByRole('heading', { name: 'Upload rollout' }).waitFor()
})

test('one watcher: its reports, its details beside them, and its terminal below, each folding away', async () => {
  const one = page.locator('.log-one')
  const details = one.getByRole('complementary', { name: 'Details' })
  assert.equal(await details.count(), 0)
  await one.getByRole('button', { name: 'Details' }).click()
  const text = await details.innerText()
  for (const said of ['You asked', 'Tell me if this rollout goes bad', 'prod-1 / petstore / upload-worker', 'errors', 'a single restart that recovers', 'you stop it']) assert.ok(text.includes(said), said)
  await one.getByRole('button', { name: 'Details' }).click()
  assert.equal(await details.count(), 0)
  const term = one.locator('.split-pane .xterm-rows')
  await button('Reports only').click()
  await term.waitFor({ state: 'detached' })
  await button('Show Chat').click()
  await term.waitFor()
})

const problems = []
async function check(where) {
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))
  for (const p of await page.evaluate(measure)) problems.push(`${where}: ${p}`)
  for (const p of await page.evaluate(() => {
    const out = []
    for (const el of document.querySelectorAll('.log-screen *')) {
      if (el.closest('.xterm')) continue
      const s = getComputedStyle(el)
      const isSide = s.overflowX === 'visible' && el.scrollWidth > el.clientWidth + 2 && el.clientWidth > 0 && s.display !== 'inline'
      if (isSide && !el.closest('.pop-box, .log-path, .log-head')) out.push(`${el.className || el.tagName} spills ${el.scrollWidth - el.clientWidth}px sideways`)
    }
    const pop = document.querySelector('.log-pop')?.getBoundingClientRect()
    if (pop && (pop.left < 0 || pop.right > innerWidth || pop.bottom > innerHeight)) out.push(`a menu leaves the window: ${Math.round(pop.left)} to ${Math.round(pop.right)}, down to ${Math.round(pop.bottom)}`)
    return [...new Set(out)]
  }))
    problems.push(`${where}: ${p}`)
}

const menu = name => async () => {
  await page.keyboard.press('Escape')
  await head().getByRole('button', { name, exact: typeof name === 'string' }).first().click()
  await pops().waitFor()
  await t.settled()
}
const STATES = [
  ['live', () => open(STORE_WORKER)],
  ['path menu', menu(/^(Workload|Levels in between)/)],
  ['pods menu', menu(/^Pods/)],
  ['fields menu', menu(/^Levels and fields/)],
  ['time menu', async () => (await menu(/^Time/)(), pops().getByText('Pick a time…').click())],
  ['watch box', menu('Add a watcher')],
  ['more menu', menu('More')],
  ['picked lines', async () => (await page.keyboard.press('Escape'), line('worker killed').first().locator('.log-text').click())],
  ['writing a comment', async () => (await toolbar().getByRole('button', { name: 'Comment' }).click(), page.getByRole('textbox', { name: 'Comment on these lines' }).fill('A comment long enough to need more than one line at any of these widths, so it has to wrap. '.repeat(4)))],
  ['long names', () => open(long)],
  ['split', () => open(STORE_WORKER, long)],
  ['overview', async () => (await page.locator('.log-tabs').getByRole('tab', { name: /^Watchers/ }).click(), button(/^Overview/).click())],
  ['overview, a report open', async () => page.getByRole('article', { name: WORST.title }).getByRole('button').first().click()],
  ['one watcher with details', async () => (await page.locator('.log-side').getByRole('button', { name: /^Customer5xx/ }).click(), page.locator('.log-one').getByRole('button', { name: 'Details' }).click())],
]

const reason = e => String(e).split('\n').map(l => l.trim()).filter(Boolean).slice(0, 2).join(' / ')

for (const [width, height] of SIZES) {
  test(`Logs and Watchers fit a ${width}×${height} window: nothing spills, overlaps or leaves it`, async () => {
    const from = problems.length
    await t.app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [width, height])
    await until(`a ${width}×${height} window`, () => page.evaluate(([w, h]) => innerWidth === w && innerHeight === h, [width, height]))
    for (const [name, go] of STATES) {
      try {
        await go()
      } catch (e) {
        problems.push(`${name}: couldn't get there: ${reason(e)}`)
        continue
      }
      await check(name)
      await t.shot(`logs-${width}x${height}-${name.replace(/\W+/g, '-')}`)
    }
    const found = [...new Set(problems.slice(from))]
    assert.equal(found.length, 0, `${found.length} problems:\n${found.join('\n')}`)
  })
}

test('Done closes the card, and stopping the agent ends the watcher and keeps its reports', async () => {
  await t.nav('logs')
  await page.locator('.log-tabs').getByRole('tab', { name: /^Watchers/ }).click()
  await button(/^Overview/).click()
  await page.getByRole('article', { name: 'The upload-worker rollout is stuck' }).getByRole('button', { name: 'Done' }).click()
  await page.getByRole('heading', { name: 'Nothing needs you' }).waitFor()
  await page.locator('.log-side').getByRole('button', { name: /^Upload rollout/ }).click()
  await page.locator('.log-one').getByRole('button', { name: 'Stop agent' }).click()
  await t.answer()
  await page.locator('.log-one').getByText('You stopped it').waitFor()
  await page.locator('.log-one').getByRole('article', { name: 'The upload-worker rollout is stuck' }).waitFor()
})

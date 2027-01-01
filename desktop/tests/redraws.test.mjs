import assert from 'node:assert/strict'
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { transcriptIn } from '../../tests/e2e/chat-world.mjs'
import { launch, until } from './harness.mjs'

const MANY = 100
const MOST_PER_ROW = 3
const ROOM = 420
const HOURS_26 = 26 * 3_600_000

let t
let page
let cdp
let built
let names = 0

const sessionFile = id => join(t.w.box.claude, 'sessions', `${id}.json`)
const sessionIs = (id, more) => writeFileSync(sessionFile(id), JSON.stringify({ ...JSON.parse(readFileSync(sessionFile(id), 'utf8')), ...more }))
const row = id => page.locator(`aside[aria-label=Agents] [data-agent="${id}"]`)
const view = name => page.getByRole('tablist', { name: 'Monitor views' }).getByRole('tab', { name: new RegExp(`^${name}`) })

const PAGES = {
  Hub: () => t.nav('hub'),
  Board: () => t.nav('board'),
  Todo: () => t.nav('todo'),
  Tickets: () => t.nav('tickets'),
  Approvals: () => t.nav('approvals'),
  'Running monitors': () => t.nav('monitors'),
  PRs: async () => {
    await t.nav('monitors')
    await view('PRs').click()
  },
  Pipelines: async () => {
    await t.nav('monitors')
    await view('Pipelines').click()
  },
  Settings: () => t.nav('settings'),
}

before(async () => {
  t = await launch({
    prepare: w => {
      const settings = w.env.AGENT_HUB_SETTINGS
      writeFileSync(settings, JSON.stringify({ ...JSON.parse(readFileSync(settings, 'utf8')), 'hub.limitGroups': false }))
      const todos = JSON.parse(readFileSync(w.env.TODO_FILE, 'utf8'))
      const api = join(w.root, 'projects', 'api')
      todos.items.push(...Array.from({ length: MANY }, (_, i) => ({ id: `t${i}`, title: `Todo ${i}`, cat: 'docs', note: '', created: Date.now() - 7_200_000, done: null, root: api, repo: 'api' })))
      writeFileSync(w.env.TODO_FILE, JSON.stringify(todos))
      const issues = Array.from({ length: MANY }, (_, i) => ({ key: `ENG-${i + 1}`, fields: { summary: `Ticket ${i}`, status: { id: '1' }, issuetype: { name: 'Story', iconUrl: '/images/icons/issuetypes/story.svg' }, priority: { name: 'High', iconUrl: '/images/icons/priorities/high.svg' }, updated: '2026-11-22T10:00:00Z', assignee: null, customfield_10016: 3 } }))
      w.jiraSaid.set('/sprint/8/issue', { body: { issues, isLast: true, nextPageToken: null } })
    },
  })
  ;({ page } = t)
  page.setDefaultTimeout(10_000)
  await t.d.call('POST', '/v1/prs/refresh?wait=true')
  cdp = await page.context().newCDPSession(page)
  await cdp.send('Profiler.enable')
  await cdp.send('Profiler.startPreciseCoverage', { callCount: true, detailed: false })
  const source = readFileSync(join(import.meta.dirname, '../dist/renderer.js'), 'utf8')
  const makers = new Set([...source.matchAll(/constructor: \w+, __v: /g)].map(m => source.lastIndexOf('function ', m.index)))
  assert.equal(makers.size, 2, 'the two functions that build an element')
  built = async () => {
    const { result } = await cdp.send('Profiler.takePreciseCoverage')
    return result
      .filter(s => s.url.endsWith('/renderer.js'))
      .flatMap(s => s.functions)
      .map(f => f.ranges[0])
      .filter(r => makers.has(r.startOffset))
      .reduce((n, r) => n + r.count, 0)
  }
})

after(async () => {
  await t?.close()
})

async function renamed(id) {
  const name = `renamed-${++names}`
  sessionIs(id, { name })
  await row(id).getByText(name).waitFor()
  await t.settled()
}

const ROWS = { Todo: MANY, Tickets: MANY, Hub: 2 * MANY, Settings: 0 }
const LAST = { Todo: '[data-todo=t99]', Tickets: '[data-ticket=ENG-100]' }

async function builtPerChange() {
  await built()
  await renamed('s-done')
  return built()
}

async function buildsItsOwnRow(name) {
  await PAGES[name]()
  if (LAST[name]) await page.locator(LAST[name]).waitFor()
  await renamed('s-done')
  const counts = [await builtPerChange(), await builtPerChange(), await builtPerChange()]
  const most = ROWS[name] * MOST_PER_ROW + ROOM
  assert.ok(Math.min(...counts) < most, `${counts} elements built, at most ${most} wanted`)
}

for (const name of Object.keys(ROWS)) test(`${name}: one agent’s change builds its own row again, and only looks at the others`, () => buildsItsOwnRow(name))

const agesShown = () =>
  page.evaluate(() =>
    [...document.querySelectorAll('.age, .todo-meta, .read-at, .ticket-read')]
      .filter(el => el.checkVisibility() && /\b\d+[smhd]\b/.test(el.textContent))
      .map(el => el.textContent),
  )

async function agesCountOn(name) {
  await PAGES[name]()
  await t.settled()
  await renamed('s-perm')
  const was = await agesShown()
  assert.ok(was.length > 0, 'it shows ages')
  await page.evaluate(ms => {
    const real = Date.now
    Date.now = () => real() + ms
  }, HOURS_26)
  await renamed('s-perm')
  const now = await agesShown()
  assert.equal(now.length, was.length)
  assert.deepEqual(now.filter((text, i) => text === was[i]), [], 'ages that stood still')
}

for (const name of Object.keys(PAGES)) test(`${name}: every age counts on when another agent changes`, () => agesCountOn(name))

const shownNow = () =>
  page.evaluate(() => {
    const kept = ['data-agent', 'data-lane', 'data-tone', 'data-monitor', 'data-pr', 'data-ticket', 'data-todo', 'aria-label', 'title', 'class', 'disabled']
    const say = el => [[el.tagName, ...kept.filter(k => el.hasAttribute(k)).map(k => `${k}=${el.getAttribute(k)}`)].join(' '), ...[...el.childNodes].flatMap(n => (n.nodeType === 1 ? (n.matches('.term') ? [] : say(n)) : n.data.trim() ? [n.data] : []))]
    return [...document.querySelectorAll('main, aside[aria-label=Agents]')].flatMap(say).map(s => s.replace(/\d+[smhd]\b( \d+m)?/g, 'AGE'))
  })

const STILL_MS = 1000
async function still() {
  let was = []
  let since = 0
  let moved = []
  const stands = async () => {
    await t.settled()
    const now = await shownNow()
    const isNew = JSON.stringify(now) !== JSON.stringify(was)
    if (isNew) {
      moved = [was.find((x, i) => x !== now[i]), now.find((x, i) => x !== was[i])]
      since = performance.now()
    }
    was = now
    return performance.now() - since > STILL_MS
  }
  await until('the page to stand still', stands, 30_000).catch(err => assert.fail(`${err.message}: ${moved}`))
  return was
}

const agents = async () => JSON.stringify((await t.d.get('/v1/snapshot')).body.agents.map(a => [a.id, a.title, a.state, a.monitors.map(m => m.event?.line)]))
async function changes(what, change) {
  const was = await agents()
  change()
  await until(what, async () => (await agents()) !== was)
}
const hears = text => appendFileSync(transcriptIn(t.w, 's-mon', 'api'), `${JSON.stringify({ type: 'user', timestamp: new Date().toISOString(), message: { role: 'user', content: `<task-notification>\n<task-id>t1</task-id>\n<summary>Monitor event: "PR #77 pipeline"</summary>\n<event>${text}</event>\n</task-notification>` } })}\n`)

async function showsWhatANewOneDoes(name, isOdd) {
  await PAGES[name]()
  await t.settled()
  await changes('one agent to stop or start', () => sessionIs('s-work', { status: isOdd ? 'idle' : 'busy', statusUpdatedAt: Date.now() }))
  await changes('another to start or stop', () => sessionIs('s-done', { status: isOdd ? 'busy' : 'idle', statusUpdatedAt: Date.now() }))
  await changes('a monitor to hear something', () => hears(`[${isOdd ? 'failed' : 'passed'}] ${name}`))
  await changes('the agent of a monitor to get a name', () => sessionIs('s-mon', { name: `watcher ${name}` }))
  assert.equal((await t.d.call('PATCH', '/v1/todos/t0', { isDone: isOdd })).status, 200)
  assert.equal((await t.d.call('PATCH', '/v1/settings', { 'tickets.showDone': isOdd })).status, 200)
  const live = await still()
  await page.reload()
  await page.getByTestId('connection').filter({ hasText: 'live' }).waitFor()
  await PAGES[name]()
  assert.deepEqual(live, await still())
}

for (const [i, name] of Object.keys(PAGES).entries()) test(`${name}: after agents, a monitor, a todo and a setting changed, it shows what it shows when opened new`, () => showsWhatANewOneDoes(name, i % 2 === 0))

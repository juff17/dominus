import assert from 'node:assert/strict'
import { appendFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, beforeEach, test } from 'node:test'
import { holdsPlace, launch, until } from './harness.mjs'
import { pullUrl, REPO_NAME } from '../../tests/fixtures/names.ts'

const PR = pullUrl(77)
const OTHER = 'https://github.com/jd/dot-demo/pull/44'
const opened = (id, agentId, agent, over = {}) => ({
  id,
  kind: 'open',
  outcome: 'done',
  by: 'user',
  proposedAt: Date.now() - 60_000,
  settledAt: Date.now() - 60_000,
  title: 'Open a PR',
  url: PR,
  agentId,
  work: { repo: REPO_NAME, forge: 'github', mr: { ref: '#77', title: 'Retry the sync', url: PR }, ticket: 'ENG-1', branch: 'ENG-1-retry', base: 'main', worktree: '', agent },
  ...over,
})

const KEPT = {
  at: Date.now(),
  prs: [
    { url: pullUrl(61), title: 'Cache the lookup', part: 'author', state: 'merged' },
    { url: pullUrl(58), title: 'Old try', part: 'author', state: 'closed' },
  ],
  tickets: ['ENG-7'],
  monitors: [{ description: 'staging api logs', kind: 'log-watcher', url: '', startedAt: 1 }],
}

const SAID = 'the session cookie had the wrong path.'
const LONG = `${SAID}\n\n${'The cookie now covers the whole site, so a login lasts from page to page. '.repeat(8)}\n\n- One row of the list\n- The end of the message`

function transcriptOf(id, claudeDir) {
  const projects = join(claudeDir, 'projects')
  return join(projects, readdirSync(projects, { recursive: true }).find(f => f.endsWith(`${id}.jsonl`)))
}

function lengthenLastMessage(claudeDir) {
  const file = transcriptOf('s-done', claudeDir)
  writeFileSync(file, readFileSync(file, 'utf8').replace(SAID, JSON.stringify(LONG).slice(1, -1)))
}

let page
let shot
let nav
let t

before(async () => {
  t = await launch({
    prepare: w => {
      lengthenLastMessage(w.box.claude)
      const state = join(w.env.XDG_STATE_HOME, 'agent-hub')
      mkdirSync(state, { recursive: true })
      mkdirSync(join(state, 'monitors'), { recursive: true })
      writeFileSync(join(state, 'monitors', 'session-links.json'), JSON.stringify({ v: 1, sessions: { 's-stopped': KEPT, 's-past': KEPT } }))
      const asks = join(w.env.XDG_STATE_HOME, 'dominus', 'approvals')
      const ask = (id, kind, title, session) => writeFileSync(join(asks, `${id}.json`), JSON.stringify({ id, kind, status: 'pending', at: Date.now() - 60_000, title, claude_session: session, session }))
      ask('1008-manual', 'manual', 'Run deploy:staging', 's-mon')
      ask('1009-open', 'open', 'Open a PR for fix-flaky', 's-perm')
      writeFileSync(join(state, 'approval-history.json'), JSON.stringify({ v: 1, approvals: [opened('a1', 's-done', 'login-bug'), opened('a2', 's-past', 'login-retry'), opened('a3', 's-work', 'parser', { url: OTHER, work: { repo: 'dot-demo', forge: 'github', mr: null, ticket: '', branch: 'x', base: 'main', worktree: '', agent: 'parser' } })] }))
    },
  })
  ;({ page, shot, nav } = t)
})

after(async () => {
  await t?.close()
})

beforeEach(async () => {
  await t.escape()
})

const work = () => page.locator('aside[aria-label=Inspector] section[aria-label=Work]')
const member = id => work().locator(`[data-member="${id}"] button`).first()
const titled = text => page.getByTestId('session-title').filter({ hasText: text }).waitFor()

test('the details panel shows a PR’s agents as one tree, and each one opens the others', async () => {
  await nav('session')
  await page.locator('aside[aria-label=Agents] [data-agent=s-done]').click()
  await titled('login-bug')
  await member('s-mon').waitFor()
  assert.match(await work().innerText(), /ENG-1[\s\S]*#77[\s\S]*Ended[\s\S]*Author[\s\S]*Monitor/)
  assert.equal(await member('s-done').getAttribute('aria-current'), 'page')
  assert.equal(await work().getByRole('button', { name: 'Stop monitor PR #77 pipeline' }).count(), 1)
  assert.equal(await page.locator('aside[aria-label=Inspector] section[aria-label="This session"] + section[aria-label=Work]').count(), 1)
  await shot('family-author')
  await member('s-mon').click()
  await titled(/babysit-77|PR #77/)
  assert.equal(await member('s-mon').getAttribute('aria-current'), 'page')
  await shot('family-monitor')
  await member('s-done').click()
  await titled('login-bug')
})

test('an author that has ended opens from Past, with the way back to the monitor', async () => {
  await member('s-past').click()
  await titled('login-retry')
  await page.locator('section[aria-label="Past session"]').waitFor()
  assert.equal(await member('s-past').getAttribute('aria-current'), 'page')
  await shot('family-past')
  await member('s-mon').click()
  await titled(/babysit-77|PR #77/)
})

test('the header names the PR and ticket only while the details panel is hidden', async () => {
  await member('s-done').click()
  await titled('login-bug')
  const ref = page.getByTestId('session-where').getByText('ENG-1')
  assert.equal(await ref.isVisible(), false)
  await page.getByRole('tab', { name: /^Changes/ }).click()
  await ref.waitFor()
  await page.getByRole('tab', { name: 'Chat', exact: true }).click()
  await ref.waitFor({ state: 'hidden' })
})

test('a PR and its ticket in Monitors each open in the browser from the arrow beside them', async () => {
  await t.app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('open:url')
    ipcMain.handle('open:url', (_e, url) => {
      globalThis.openedUrls = [...(globalThis.openedUrls ?? []), url]
      return ''
    })
  })
  await nav('monitors')
  const head = page.locator(`[aria-label="Running monitors"] [data-family="${PR}"] header`)
  await head.getByRole('button', { name: 'Open PR #77', exact: true }).click()
  await head.getByRole('button', { name: 'Open ENG-1 in Jira', exact: true }).click()
  await until('both links opened', async () => (await t.app.evaluate(() => globalThis.openedUrls ?? [])).length === 2)
  const [pr, ticket] = await t.app.evaluate(() => globalThis.openedUrls)
  assert.equal(pr, PR)
  assert.match(ticket, /\/browse\/ENG-1$/)
  await shot('family-monitors-links')
})

test('a Monitors card with a ticket, a badge and checks still shows the PR’s whole number', async () => {
  await t.app.evaluate(({ ipcMain }, pr) => {
    const handlers = ipcMain._invokeHandlers
    const real = handlers.get('api:call')
    globalThis.restoreCalls = () => handlers.set('api:call', real)
    handlers.set('api:call', async (e, method, path, ...rest) => {
      const reply = await real(e, method, path, ...rest)
      return path === '/v1/prs' ? { ...reply, body: { ...reply.body, prs: [pr] } } : reply
    })
  }, { forge: 'github', host: 'github.com', repo: REPO_NAME, number: 77, url: PR, title: 'Retry the sync', draft: false, head: 'ENG-1-retry', base: 'main', pipeline: { state: 'passed', done: 100, total: 100 }, reviews: { changes: true }, branch: { state: 'ok', behind: 0 }, mine: true, review: false, monitorKey: null, reviewAgent: null })
  try {
    await page.reload()
    await nav('monitors')
    const head = page.locator(`[aria-label="Running monitors"] [data-family="${PR}"] header`)
    await head.getByText('changes asked').waitFor()
    await head.getByText('100/100').waitFor()
    const cut = await head.getByText('#77').evaluate(n => n.scrollWidth - n.clientWidth)
    assert.equal(cut, 0)
    await shot('family-monitors-crowded')
  } finally {
    await t.app.evaluate(() => globalThis.restoreCalls())
    await page.reload()
  }
})

test('Monitors groups a PR’s monitor with the agents on it', async () => {
  await nav('monitors')
  const list = page.locator('[aria-label="Running monitors"]')
  const group = list.locator(`[data-family="${PR}"]`)
  await group.waitFor()
  assert.match(await group.locator('header').innerText(), /ENG-1/)
  await group.locator('[data-monitor="s-mon:t1"]').click()
  await page.locator('aside[aria-label="Selected monitor"]').waitFor()
  await shot('family-monitors')
  await group.locator('[data-member=s-done]').click()
  const pane = page.locator('aside[aria-label="Selected agent"]')
  await pane.getByRole('region', { name: 'Last message' }).getByText(/session cookie had the wrong path/).waitFor()
  await pane.getByRole('region', { name: 'Chat' }).locator('.term').first().waitFor()
  const said = pane.getByRole('region', { name: 'Last message' })
  const grip = pane.getByRole('separator')
  const shareNow = async () => Number(await grip.getAttribute('aria-valuenow'))
  const heights = async () => ({ said: (await said.boundingBox()).height, chat: (await pane.getByRole('region', { name: 'Chat' }).boundingBox()).height })
  const line = said.locator('.split-line')
  const whole = said.getByRole('article', { name: 'Last message' })
  const isCut = () => line.evaluate(el => el.scrollWidth > el.clientWidth && el.clientHeight < 2 * Number.parseFloat(getComputedStyle(el).lineHeight))
  const first = await heights()
  assert.ok(await isCut(), 'the last message is one line, cut where the panel ends')
  assert.equal(await whole.count(), 0)
  assert.ok(first.said < first.chat, 'the chat gets the rest')
  await shot('family-monitors-agent')
  const fitted = await shareNow()
  await grip.press('ArrowDown')
  await grip.press('ArrowDown')
  await until('the divider to move', async () => (await shareNow()) > fitted)
  const end = whole.getByRole('listitem').filter({ hasText: 'The end of the message' })
  await end.scrollIntoViewIfNeeded()
  const [paneBox, endBox] = [await said.boundingBox(), await end.boundingBox()]
  assert.ok(endBox.y >= paneBox.y && endBox.y + endBox.height <= paneBox.y + paneBox.height, 'the end of the message scrolls into the pane')
  await grip.dblclick()
  await until('a double click to go back to one line', async () => (await heights()).said === first.said && (await isCut()))
  await pane.getByRole('button', { name: 'Last message only' }).click()
  await end.waitFor()
  assert.equal(await line.count(), 0)
  await shot('family-monitors-agent-whole')
  const next = { type: 'assistant', timestamp: new Date().toISOString(), message: { role: 'assistant', content: [{ type: 'text', text: `The tests pass too. ${'Each one ran twice. '.repeat(20)}That was the newest message.` }], stop_reason: 'end_turn' } }
  appendFileSync(transcriptOf('s-done', t.w.box.claude), `${JSON.stringify(next)}\n`)
  await whole.getByText('That was the newest message.').waitFor()
  await pane.getByRole('button', { name: 'Show Chat' }).click()
  await pane.getByRole('button', { name: 'Chat only' }).click()
  await pane.getByRole('button', { name: 'Show Last message' }).click()
  await group.locator('[data-member=s-past]').click()
  await pane.getByRole('log', { name: 'Transcript, read-only' }).waitFor()
  assert.equal(await pane.getByRole('button', { name: 'Open from Past' }).count(), 1)
  await shot('family-monitors-ended')
  await group.locator('[data-member=s-done]').click()
  await pane.getByRole('button', { name: 'Go to session' }).click()
  await titled('login-bug')
  await until('the tree', () => work().isVisible())
})

test('a PR in the PRs list shows its checks and reviews under it', async () => {
  await nav('monitors')
  await page.getByRole('button', { name: 'Refresh' }).click()
  await until('the PR list', async () => (await t.d.get('/v1/prs')).body.prs.some(p => p.url === OTHER))
  await nav('session')
  await page.locator('aside[aria-label=Agents] [data-agent=s-work]').click()
  await titled('parser')
  await work().getByTestId('pr-facts').waitFor()
  await until('its state', async () => /#44\s+Open/.test(await work().innerText()))
  await shot('family-facts')
})

test('a session keeps its merged and closed PRs, its ticket and its ended monitor, stopped or in Past', async () => {
  const kept = [/ENG-7/, /#61\s+Merged/, /#58\s+Closed/, /staging api logs\s+ended/]
  const showsAll = async () => {
    const text = await work().innerText()
    return kept.every(k => k.test(text))
  }
  await nav('session')
  await page.locator('aside[aria-label=Agents] [data-agent=s-stopped]').click()
  await until('the links of the stopped session', showsAll)
  assert.equal(await work().getByRole('button', { name: /Stop monitor/ }).count(), 0)
  await shot('family-kept')
  await page.locator('aside[aria-label=Agents]').getByRole('button', { name: /^Past/ }).click({ timeout: 5000 })
  await page.locator('aside[aria-label=Agents] [data-past=s-past]').click({ timeout: 5000 })
  await titled('login-retry')
  await until('the links of the past session', showsAll)
  await shot('family-kept-past')
})

test('scrolling up in a past transcript reads the older turns by itself, and holds your place', async () => {
  const turn = i => ({ type: 'assistant', timestamp: new Date(Date.now() - 600_000 + i).toISOString(), message: { role: 'assistant', content: [{ type: 'text', text: `Turn ${i} of the past.` }], stop_reason: 'end_turn' } })
  appendFileSync(transcriptOf('s-past', t.w.box.claude), Array.from({ length: 450 }, (_, i) => `${JSON.stringify(turn(i))}\n`).join(''))
  await nav('session')
  await page.locator('aside[aria-label=Agents] [data-agent=s-done]').click()
  await titled('login-bug')
  await page.locator('aside[aria-label=Agents] [data-past=s-past]').click()
  const flow = page.getByRole('log', { name: 'Transcript, read-only' }).locator('.transcript-body')
  const line = n => flow.getByText(`Turn ${n} of the past.`, { exact: true })
  await line(449).waitFor()
  await t.settled()
  assert.equal(await line(249).count(), 0, 'nothing older is read until you scroll')
  await holdsPlace(flow, line(251), line(249))
  await flow.evaluate(el => el.scrollTo(0, 0))
  await line(0).waitFor()
  assert.equal(await flow.getByRole('button', { name: /older/ }).count(), 0)
})

test('each approval that waits shows under its agent, and opens where it is approved', async () => {
  const row = id => work().locator(`[data-approval="${id}"]`)
  const back = async () => {
    await nav('session')
    await page.locator('aside[aria-label=Agents] [data-agent=s-done]').click()
    await titled('login-bug')
  }
  await back()
  await row('1001-push-gizmo').waitFor()
  assert.equal(await work().locator('[data-member=s-mon] + .tree-kids [data-approval="1001-push-gizmo"]').count(), 1)
  assert.equal(await row('1005-jira-handed').count(), 0)
  assert.equal(await work().getByRole('button', { name: /^(Approve|Reject)/ }).count(), 0)
  await shot('family-approvals')
  await row('1002-reply-ci').click()
  await until('the approval to open in Approvals', async () => (await page.locator('[data-proposal="1002-reply-ci"]').getAttribute('aria-current')) === 'page')
  await back()
  await row('1008-manual').click()
  await until('the manual job to open in Monitors', async () => (await page.locator('[data-ask="1008-manual"] .run-ask-open').getAttribute('aria-current')) === 'page')
  await back()
  await page.locator('aside[aria-label=Agents] [data-agent=s-perm]').click()
  await titled('flaky-test')
  await row('1009-open').waitFor()
  await shot('family-approvals-alone')
})

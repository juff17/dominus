import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, beforeEach, test } from 'node:test'
import { launch, until } from './harness.mjs'

const PR = 'https://github.com/jl/gad/pull/77'
const OTHER = 'https://github.com/jl/dotfiles/pull/44'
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
  work: { repo: 'gad', forge: 'github', mr: { ref: '#77', title: 'Retry the sync', url: PR }, ticket: 'ENG-1', branch: 'ENG-1-retry', base: 'main', worktree: '', agent },
  ...over,
})

const KEPT = {
  at: Date.now(),
  prs: [
    { url: 'https://github.com/jl/gad/pull/61', title: 'Cache the lookup', part: 'author', state: 'merged' },
    { url: 'https://github.com/jl/gad/pull/58', title: 'Old try', part: 'author', state: 'closed' },
  ],
  tickets: ['ENG-7'],
  monitors: [{ description: 'staging api logs', kind: 'log-watcher', url: '', startedAt: 1 }],
}

let page
let shot
let nav
let t

before(async () => {
  t = await launch({
    prepare: w => {
      const state = join(w.env.XDG_STATE_HOME, 'agent-hub')
      mkdirSync(state, { recursive: true })
      mkdirSync(join(state, 'monitors'), { recursive: true })
      writeFileSync(join(state, 'monitors', 'session-links.json'), JSON.stringify({ v: 1, sessions: { 's-stopped': KEPT, 's-past': KEPT } }))
      writeFileSync(join(state, 'approval-history.json'), JSON.stringify({ v: 1, approvals: [opened('a1', 's-done', 'login-bug'), opened('a2', 's-past', 'login-retry'), opened('a3', 's-work', 'parser', { url: OTHER, work: { repo: 'dotfiles', forge: 'github', mr: null, ticket: '', branch: 'x', base: 'main', worktree: '', agent: 'parser' } })] }))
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
  await page.getByRole('tab', { name: 'Terminal', exact: true }).click()
  await ref.waitFor({ state: 'hidden' })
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
  const isWhole = () => said.locator('.split-text').evaluate(el => el.scrollHeight <= el.clientHeight)
  const first = await heights()
  assert.ok(await isWhole(), 'the last message shows whole')
  assert.ok(first.said < first.chat, 'the chat gets the rest')
  const writeText = text => said.locator('.split-text').evaluate((el, s) => { el.firstChild.data = s }, text)
  const before = await said.locator('.split-text').innerText()
  await writeText('A longer message that wraps over a few lines. '.repeat(12))
  await until('the pane to grow with its message', async () => (await heights()).said > first.said && (await isWhole()))
  await writeText(before)
  await until('the pane to shrink back', async () => (await heights()).said === first.said)
  await shot('family-monitors-agent')
  const fitted = await shareNow()
  await grip.press('ArrowDown')
  await grip.press('ArrowDown')
  await until('the divider to move', async () => (await shareNow()) > fitted)
  await grip.dblclick()
  await until('a double click to fit the message again', async () => (await heights()).said === first.said)
  await pane.getByRole('button', { name: 'Last message only' }).click()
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

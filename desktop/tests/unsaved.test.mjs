import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, beforeEach, test } from 'node:test'
import { launch, until } from './harness.mjs'

let t
let d
let w
let page
let nav

before(async () => {
  t = await launch()
  ;({ d, w, page, nav } = t)
})

after(async () => {
  await t?.close()
})

beforeEach(async () => {
  await t.escape()
})

const setting = async key => (await d.get('/v1/settings')).body.sections.flatMap(s => s.rows).find(r => r.key === key)?.value

async function readAgain(ending, run) {
  const release = await t.holdReplies(ending)
  await run()
  await release.isHeld()
  await release()
  await t.painted()
}

test('Settings: a typed number outlives a reload, follows its own saved value, and is never drawn empty', async () => {
  await nav('board')
  await page.evaluate(() => {
    const wanted = '[data-setting="general.terminalTextSize"] .setting-typed input'
    globalThis.firstDrawn = null
    const watch = new MutationObserver(() => {
      const el = document.querySelector(wanted)
      if (!el) return
      globalThis.firstDrawn = el.value
      watch.disconnect()
    })
    watch.observe(document.body, { childList: true, subtree: true })
  })
  await nav('settings')
  await page.locator('[data-section=general]').click()
  const size = page.locator('[data-setting="general.terminalTextSize"] .setting-typed input')
  await size.waitFor()
  assert.equal(await page.evaluate(() => globalThis.firstDrawn), '13')
  await size.fill('16')
  const asked = await setting('hub.askStopAgent')
  await readAgain('/v1/settings', () => d.call('PATCH', '/v1/settings', { 'hub.askStopAgent': !asked }))
  assert.equal(await size.inputValue(), '16')
  await size.blur()
  await until('the size saved', async () => (await setting('general.terminalTextSize')) === 16)
  await d.call('PATCH', '/v1/settings', { 'general.terminalTextSize': 15 })
  await until('the field to follow', async () => (await size.inputValue()) === '15')
  await d.call('DELETE', '/v1/settings/general.terminalTextSize')
  await d.call('PATCH', '/v1/settings', { 'hub.askStopAgent': asked })
})

test('Settings: a saved prompt fills its box, and leaving the box untouched saves nothing', async () => {
  const [{ id }] = (await d.get('/v1/prompts')).body.prompts
  await d.call('PUT', `/v1/prompts/${id}`, { body: 'Keep it short.' })
  await nav('board')
  await nav('settings')
  await page.locator('[data-section=hub]').click()
  const box = page.locator(`[data-prompt="${id}"] textarea`)
  await until('the saved prompt', async () => (await box.inputValue()) === 'Keep it short.')
  const saves = await t.asked('PUT /v1/prompts/')
  await box.focus()
  await box.blur()
  await t.settled()
  assert.equal(await t.asked('PUT /v1/prompts/'), saves)
  assert.equal((await d.get('/v1/prompts')).body.prompts.find(p => p.id === id).body, 'Keep it short.')
  await box.fill('Keep it shorter.')
  await readAgain('/v1/prompts', () => d.call('PATCH', '/v1/settings', { 'hub.groupMax': 4 }))
  assert.equal(await box.inputValue(), 'Keep it shorter.')
  await d.call('DELETE', '/v1/settings/hub.groupMax')
})

test('Settings: the Jira login shows what is saved', async () => {
  await nav('settings')
  await page.locator('[data-section=jira]').click()
  await until('the saved site', async () => (await page.getByLabel('Jira site').inputValue()) === w.env.JIRA_SITE)
  assert.equal(await page.getByLabel('Jira email').inputValue(), 'me@example.com')
})

test('Approvals: an edited reply and an unticked commit outlive a read on window focus', async () => {
  await nav('approvals')
  const refocus = id => readAgain(`/v1/proposals/${id}`, () => page.evaluate(() => window.dispatchEvent(new Event('focus'))))
  await page.locator('[data-proposal="1002-reply-ci"]').click()
  const body = page.getByLabel('Body')
  await body.fill('Half a thought')
  await refocus('1002-reply-ci')
  assert.equal(await body.inputValue(), 'Half a thought')
  await page.locator('[data-proposal="1001-push-gizmo"]').click()
  const commits = page.locator('.ap-detail input[type=checkbox]')
  await until('the commits', async () => (await commits.count()) > 1)
  await commits.first().uncheck()
  await refocus('1001-push-gizmo')
  assert.equal(await commits.first().isChecked(), false)
})

test('Tickets: a draft card follows its writer until the user types, then keeps what was typed', async () => {
  await d.call('POST', '/v1/tickets/refresh?wait=true')
  const { id } = (await d.call('POST', '/v1/tickets/drafts', { ask: 'keep my edit' })).body
  const { args } = await w.waitCall(c => c.args[0] === '--session-id' && c.args.at(-1).includes(`write draft ${id}`), 'draft writer')
  await until('the writer', async () => (await d.get('/v1/snapshot')).body.agents.some(a => a.id === args[1] && a.jobId))
  const token = readFileSync(join(w.box.env.XDG_RUNTIME_DIR, 'agent-hub', 'mcp.token'), 'utf8').trim()
  const { pid } = JSON.parse(readFileSync(join(w.box.claude, 'sessions', `${args[1]}.json`), 'utf8'))
  const write = async (version, body) => {
    const r = await d.call('POST', `/v1/tickets/drafts/${id}/versions`, { version, title: '[api] Keep my edit', body }, { authorization: `Bearer ${token}`, 'dominus-caller': String(pid) })
    assert.ok(r.status < 300, JSON.stringify(r.body))
  }
  await write(0, 'First words')
  await nav('tickets')
  await page.getByRole('tab', { name: /Drafts/ }).click()
  await page.getByText('Keep my edit').first().click()
  const card = page.getByRole('dialog', { name: /Ticket draft/ })
  await card.getByRole('radio', { name: 'Markdown' }).click()
  const source = card.getByLabel('Ticket markdown')
  await until('the first version', async () => (await source.inputValue()) === 'First words')
  await write(1, 'Second words')
  await until('the second version', async () => (await source.inputValue()) === 'Second words')
  await source.fill('My own words')
  await t.settled()
  const seen = await t.heard(`POST /v1/tickets/drafts/${id}/seen`)
  await write(2, 'Third words')
  await until('the third version', async () => (await d.get(`/v1/tickets/drafts/${id}`)).body.version === 3)
  await until('the card to show the third version', async () => (await t.heard(`POST /v1/tickets/drafts/${id}/seen`)) > seen)
  assert.equal(await source.inputValue(), 'My own words')
})

import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'
import { launch, until } from './harness.mjs'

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
  await page.locator('[data-ticket=ENG-1]').click()
  const drawer = page.locator('aside[aria-label=ENG-1]')
  await drawer.waitFor()
  assert.equal(await drawer.getByRole('textbox').count(), 0)
  const before = w.calls('claude-calls').length
  await drawer.getByRole('button', { name: 'Start reviewer', exact: true }).click()
  const review = await until('the review', async () => w.calls('claude-calls').slice(before).find(c => c.args[0] === '--bg'))
  assert.match(review.args.at(-1), /review .*ENG-1/)
  assert.doesNotMatch(review.args.at(-1), /Context from the user/)
})

test('Automations: turn a Jira column on, change its setting, turn it off, and Tickets has no Automation tab', async () => {
  const rules = async () => (await t.d.get('/v1/automations')).body.rules.filter(r => r.event === 'column')
  await nav('tickets')
  await page.locator('[data-ticket=ENG-1]').waitFor()
  assert.equal(await page.getByRole('tablist', { name: 'Tickets views' }).getByRole('tab').count(), 2)
  await nav('automations')
  await page.locator('[data-open=column-review]').click()
  const card = page.locator('[data-topic=column-review] [data-which="2"]')
  await card.getByRole('switch').click()
  await until('the rule saved', async () => (await rules()).length === 1)
  const [r] = await rules()
  assert.deepEqual([r.which, r.act, r.opt, r.isOn], ['2', 'review', 'report', true])
  await card.getByLabel(/^What it may do/).selectOption('fix')
  await until('its setting saved', async () => (await rules())[0]?.opt === 'fix')
  await card.getByRole('switch').click()
  await until('the rule off', async () => (await rules())[0]?.isOn === false)
})

test('Automations: everyone’s answer changes, a name GitHub can’t have is refused, and Escape closes the search', async () => {
  const gates = async () => (await t.d.get('/v1/automations')).body.rules.filter(r => r.app === 'github' && r.event === 'comment').map(r => `${r.which} ${r.gate}`)
  await nav('automations')
  await page.locator('[role=tab][data-app=github]').click()
  await page.locator('[data-open=comment]').click()
  const panel = page.locator('[data-topic=comment]')
  await panel.locator('[data-which=rest] select.auto-answer').selectOption('auto')
  await until('the answer saved', async () => (await gates()).includes('rest auto'))
  await panel.getByRole('button', { name: 'Add a person' }).click()
  const search = panel.getByLabel('Search people')
  await search.fill('not a name')
  await search.press('Enter')
  await panel.getByRole('status').waitFor()
  await page.keyboard.press('Escape')
  await panel.getByRole('dialog').waitFor({ state: 'detached' })
})

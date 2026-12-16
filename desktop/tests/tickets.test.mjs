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

test('Automations holds the Jira rules: add one, turn it off, remove it', async () => {
  const rules = async () => (await t.d.get('/v1/tickets')).body.rules
  await nav('automations')
  const main = page.locator('main[aria-label=Automations]')
  await main.getByLabel("New rule's column").selectOption('2')
  await main.getByLabel("New rule's action").selectOption('review')
  await main.getByRole('button', { name: 'Add rule' }).click()
  const row = main.locator('[data-rule="2:review"]')
  await row.waitFor()
  assert.deepEqual(await rules(), [{ column: '2', role: 'review', isFix: false, isOn: true }])
  await row.getByRole('switch').click()
  await until('the rule off', async () => (await rules())[0]?.isOn === false)
  await row.getByRole('button', { name: /^Remove the rule/ }).click()
  await until('no rules', async () => (await rules()).length === 0)
  await nav('tickets')
  const tabs = page.getByRole('tablist', { name: 'Tickets views' }).getByRole('tab')
  await tabs.first().waitFor()
  assert.equal(await tabs.count(), 2)
})

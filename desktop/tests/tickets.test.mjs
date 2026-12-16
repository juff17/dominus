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

test('Automations: add a Jira rule, turn it off, remove it, and Tickets has no Automation tab', async () => {
  const rules = async () => (await t.d.get('/v1/automations')).body.rules.filter(r => r.event === 'column')
  await nav('tickets')
  await page.locator('[data-ticket=ENG-1]').waitFor()
  assert.equal(await page.getByRole('tablist', { name: 'Tickets views' }).getByRole('tab').count(), 2)
  await nav('automations')
  const column = page.locator('[data-event=column]')
  await column.getByRole('button', { name: /^Add a rule/ }).click()
  await column.getByLabel('Which').selectOption('2')
  await column.getByLabel('Do this').selectOption('review')
  await column.getByRole('button', { name: 'Add', exact: true }).click()
  await until('the rule saved', async () => (await rules()).length === 1)
  const [r] = await rules()
  assert.deepEqual([r.which, r.act, r.opt, r.isOn], ['2', 'review', 'report', true])
  const row = column.locator(`[data-rule="${r.id}"]`)
  await row.getByRole('switch').click()
  await until('the rule off', async () => (await rules())[0]?.isOn === false)
  await row.getByRole('button', { name: /^Remove the rule/ }).click()
  await until('no rules', async () => (await rules()).length === 0)
})

test('Automations: a name GitHub can’t have is refused, and Escape closes the list', async () => {
  await nav('automations')
  await page.locator('[role=tab][data-app=github]').click()
  const comment = page.locator('[data-event=comment]')
  await comment.locator('[data-rule="github-comment-rest-fix"]').getByText('by anyone').waitFor()
  await comment.getByRole('button', { name: /^Add a rule/ }).click()
  await comment.getByRole('button', { name: 'Which' }).click()
  await comment.getByLabel('Add someone').fill('not a name')
  await comment.getByLabel('Add someone').press('Enter')
  await comment.getByRole('status').waitFor()
  await page.keyboard.press('Escape')
  await comment.getByRole('dialog').waitFor({ state: 'detached' })
  await comment.getByRole('button', { name: 'Cancel the new rule' }).click()
})

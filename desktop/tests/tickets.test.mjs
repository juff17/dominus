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

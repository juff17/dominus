import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'
import { launch, until } from './harness.mjs'

let page
let shot
let t

before(async () => {
  t = await launch()
  ;({ page, shot } = t)
})

after(async () => {
  await t?.close()
})

beforeEach(async () => {
  await t.escape()
})

test('a card or monitor row shows its task on hover, in every lane', async () => {
  await page.locator('section[aria-label=Working] [data-agent=s-work]').hover()
  const tip = page.getByRole('tooltip')
  await tip.waitFor()
  assert.match(await tip.innerText(), /Refactor the parser/)
  await shot('board-tooltip')
  assert.match(await tip.innerText(), /You\s*Refactor the parser/)
  assert.match(await tip.innerText(), /refactor-the-parser/)
  assert.match(await tip.innerText(), /\d+%/)
  for (const [at, text] of [
    ['section[aria-label="Needs you"] [data-agent=s-perm]', /Fix the flaky checkout test/],
    ['section[aria-label=Done] [data-agent=s-done]', /Recap\s*I fixed the login bug by correcting the cookie path\. Next is a review\./],
    ['section[aria-label=Monitors] [data-monitor="s-mon:t1"]', /PR #77 pipeline/],
  ]) {
    await page.locator(at).hover()
    await until(`the tooltip for ${at}`, async () => text.test(await tip.innerText()))
  }
  assert.match(await tip.innerText(), /started .* ago/)
  await page.mouse.move(5, 5)
  await tip.waitFor({ state: 'detached' })
})

import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'
import { launch } from './harness.mjs'

let page
let shot
let t
let tip
let approvals

before(async () => {
  t = await launch()
  ;({ page, shot } = t)
  tip = page.getByTestId('title-tip')
  approvals = page.locator('nav[aria-label=Dominus] [data-screen=approvals]')
})

after(async () => {
  await t?.close()
})

beforeEach(async () => {
  await t.escape()
  await page.mouse.move(700, 5)
  await tip.waitFor({ state: 'detached' })
})

test('hovering shows the title in the app’s own tip, and never the desktop’s', async () => {
  const title = await approvals.getAttribute('title')
  await approvals.hover()
  await tip.waitFor()
  assert.equal(await tip.innerText(), title)
  assert.equal(await approvals.getAttribute('title'), '')
  await shot('title-tip')
  await page.mouse.move(700, 5)
  await tip.waitFor({ state: 'detached' })
  assert.equal(await approvals.getAttribute('title'), title)
})

test('a title that changes under the pointer changes the tip', async () => {
  const title = await approvals.getAttribute('title')
  await approvals.hover()
  await tip.waitFor()
  await approvals.evaluate(el => el.setAttribute('title', 'Approvals: 9 notes'))
  await tip.filter({ hasText: 'Approvals: 9 notes' }).waitFor()
  await page.mouse.move(700, 5)
  await tip.waitFor({ state: 'detached' })
  assert.equal(await approvals.getAttribute('title'), 'Approvals: 9 notes')
  await approvals.evaluate((el, was) => el.setAttribute('title', was), title)
})

test('a disabled button still says why, and a press or Escape closes the tip', async () => {
  await approvals.evaluate(el => {
    el.disabled = true
  })
  await approvals.hover({ force: true })
  await tip.waitFor()
  await page.keyboard.press('Escape')
  await tip.waitFor({ state: 'detached' })
  await approvals.evaluate(el => {
    el.disabled = false
  })
})

test('the keyboard shows it too, above an open dialog', async () => {
  await page.keyboard.press('Control+n')
  const dialog = page.getByRole('dialog', { name: 'New agent' })
  await dialog.waitFor()
  const close = dialog.getByRole('button', { name: 'Close' })
  await close.hover()
  await tip.waitFor()
  assert.equal(await tip.innerText(), 'Close')
  assert.ok(await tip.evaluate(el => el.matches(':popover-open')))
  await page.mouse.move(700, 5)
  await tip.waitFor({ state: 'detached' })
  await close.focus()
  await page.keyboard.press('Tab')
  await page.keyboard.press('Shift+Tab')
  await tip.filter({ hasText: 'Close' }).waitFor()
  await shot('title-tip-dialog')
})

import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'
import { launch, until } from './harness.mjs'

let page
let shot
let nav
let t

before(async () => {
  t = await launch()
  ;({ page, shot, nav } = t)
})

after(async () => {
  await t?.close()
})

beforeEach(async () => {
  await t.escape()
})

test('Sessions lists every monitor in a side panel that folds away and opens a monitor’s session', async () => {
  await nav('session')
  await page.locator('aside[aria-label=Agents] [data-agent=s-perm]').click()
  const panel = page.locator('aside[aria-label=Monitors]')
  const show = panel.getByRole('button', { name: 'Show monitors' })
  if (await show.count()) await show.click()
  const row = panel.locator('[data-monitor="s-mon:t1"]')
  await row.waitFor()
  assert.match(await panel.innerText(), /WATCHING|NEEDS YOU/)
  assert.equal(await row.evaluate(n => n.classList.contains('sel')), false)
  await shot('session-monitors')
  await row.click()
  await page.getByTestId('session-title').filter({ hasText: /babysit-77|PR #77/ }).waitFor()
  assert.equal(await row.evaluate(n => n.classList.contains('sel')), true)
  await panel.getByRole('button', { name: 'Hide monitors' }).click()
  await until('the panel to fold', async () => (await panel.evaluate(n => n.getBoundingClientRect().width)) === 44)
  assert.equal(await row.count(), 0)
  await nav('board')
  await nav('session')
  await panel.getByRole('button', { name: 'Show monitors' }).click()
  await row.waitFor()
  await panel.getByRole('button', { name: 'Open Monitors →' }).click()
  await page.locator('main[aria-label=Monitors]').waitFor()
})

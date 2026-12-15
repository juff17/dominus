import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'
import { launch } from './harness.mjs'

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

test('the Changes tab hides the details panel until Details opens it', async () => {
  await nav('session')
  await page.locator('aside[aria-label=Agents] [data-agent=s-done]').click()
  await page.getByTestId('session-title').filter({ hasText: 'login-bug' }).waitFor()
  const folder = page.getByRole('button', { name: 'Open folder' })
  await page.getByRole('tab', { name: /^Changes/ }).click()
  await folder.waitFor({ state: 'hidden' })
  await page.getByRole('button', { name: 'Details', exact: true }).click()
  await folder.waitFor()
  await shot('session-changes-details')
  await page.getByRole('button', { name: 'Hide details' }).click()
  await folder.waitFor({ state: 'hidden' })
  await page.getByRole('tab', { name: 'Terminal', exact: true }).click()
  await folder.waitFor()
})

test('Stop is offered only on an agent that is Done or Idle', async () => {
  await nav('session')
  await page.locator('aside[aria-label=Agents] [data-agent=s-perm]').click()
  await page.getByTestId('session-title').filter({ hasText: 'flaky-test' }).waitFor()
  const stop = page.locator('section[aria-label=Session] header').getByRole('button', { name: 'Stop agent', exact: true })
  assert.equal(await stop.count(), 0)
  await page.locator('aside[aria-label=Agents] [data-agent=s-done]').click()
  await stop.waitFor()
})

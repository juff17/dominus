import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'
import { clickInRow, launch } from './harness.mjs'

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
  await page.getByRole('button', { name: 'Details', exact: true }).click()
  await folder.waitFor()
  await page.getByRole('button', { name: 'Details', exact: true }).press('Enter')
  await folder.waitFor({ state: 'hidden' })
  await page.getByRole('button', { name: 'Details', exact: true }).click()
  await folder.waitFor()
  await page.getByTestId('session-title').click()
  await folder.waitFor({ state: 'hidden' })
  await page.getByRole('tab', { name: 'Terminal', exact: true }).click()
  await folder.waitFor()
})

test('Close when merged is picked for one agent, and the pick is still there after another was open', async () => {
  await nav('session')
  const open = async (id, title) => {
    await page.locator(`aside[aria-label=Agents] [data-agent=${id}]`).click()
    await page.getByTestId('session-title').filter({ hasText: title }).waitFor()
  }
  const box = on => page.getByRole('checkbox', { name: 'Close when merged', checked: on, disabled: false })
  await open('s-done', 'login-bug')
  await box(false).click()
  await box(true).waitFor()
  await open('s-perm', 'flaky-test')
  await box(false).waitFor()
  await open('s-done', 'login-bug')
  await box(true).click()
  await box(false).waitFor()
})

test('Stop is offered on an agent that needs you as well as one that is Done', async () => {
  await nav('session')
  await page.locator('aside[aria-label=Agents] [data-agent=s-perm]').click()
  await page.getByTestId('session-title').filter({ hasText: 'flaky-test' }).waitFor()
  const stop = page.locator('section[aria-label=Session] header').getByRole('button', { name: 'Stop agent', exact: true })
  await stop.waitFor()
  await page.locator('aside[aria-label=Agents] [data-agent=s-done]').click()
  await stop.waitFor()
})

test('× on a working agent asks first, and Cancel leaves it running', async () => {
  await nav('session')
  await clickInRow(page.locator('aside[aria-label=Agents] [data-agent=s-work]'), page.getByRole('button', { name: 'Stop parser' }))
  const ask = page.getByRole('alertdialog')
  await ask.getByText('Stop background agent parser mid-task? Its conversation is kept.').waitFor()
  assert.equal(await ask.getByLabel("Don’t ask again").count(), 0)
  await ask.getByRole('button', { name: 'Cancel' }).click()
  assert.ok(!t.w.calls('claude-calls').some(c => c.args[0] === 'stop' && c.args[1] === 'job-work'))
})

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

test('New agent keeps what was picked before the saved defaults load', async () => {
  await nav('board')
  const release = await t.holdReplies('/v1/settings')
  await page.keyboard.press('Control+n')
  const dialog = page.getByRole('dialog', { name: 'New agent' })
  await dialog.waitFor()
  assert.equal(await dialog.getByRole('radio', { name: 'Default folder' }).count(), 0)
  const model = dialog.getByRole('combobox', { name: 'Model' })
  const effort = dialog.getByRole('combobox', { name: 'Effort' })
  const mode = dialog.getByRole('combobox', { name: 'Permission mode' })
  await effort.selectOption('max')
  await mode.selectOption('plan')
  await dialog.getByRole('radio', { name: 'Current branch' }).check()
  await release()
  await until('the saved model', async () => (await model.inputValue()) !== 'default')
  assert.equal(await effort.inputValue(), 'max')
  assert.equal(await mode.inputValue(), 'plan')
  assert.equal(await dialog.getByRole('radio', { name: 'Current branch' }).isChecked(), true)
  await t.escape()
})

test('Escape closes an open dropdown first, and the dialog on the next press', async () => {
  await page.keyboard.press('Control+n')
  const dialog = page.getByRole('dialog', { name: 'New agent' })
  await dialog.waitFor()
  const isListOpen = () => page.evaluate(() => Boolean(document.querySelector('select:open')))
  await dialog.getByRole('combobox', { name: 'Model' }).click()
  await until('the list open', isListOpen)
  await page.keyboard.press('Escape')
  await until('the list closed', async () => !(await isListOpen()))
  assert.equal(await dialog.count(), 1)
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })
})

import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { VIEWS } from './features.mjs'
import { launch } from './harness.mjs'

let t

before(async () => {
  t = await launch()
})
after(async () => {
  await t?.close()
})

test('approvals: a video an agent attached plays before you approve it', async () => {
  await VIEWS.get('approvals-video-open')(t)
  const video = t.page.getByRole('dialog', { name: 'Video 2 of 2' }).getByTestId('shot-video')
  assert.ok((await video.evaluate(v => v.currentTime)) > 0, 'the video did not move')
  await video.focus()
  await t.page.keyboard.press('ArrowLeft')
  await video.waitFor()
  await t.page.getByRole('dialog').getByRole('button', { name: 'Previous' }).click()
  await t.page.getByRole('dialog', { name: 'Screenshot 1 of 2' }).getByTestId('shot-image').waitFor()
})

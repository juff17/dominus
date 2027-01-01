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

test('approvals: a video the app can’t read says so, so nobody approves one unseen', async () => {
  await VIEWS.get('approvals-video-broken')(t)
  await t.page.getByRole('button', { name: 'Open video 1: unread.mp4' }).click()
  await t.page.getByRole('dialog', { name: 'Video 1 of 1' }).getByText('This video can’t play here').waitFor()
  await t.escape()
})

test('approvals: a video an agent attached plays before you approve it', async () => {
  await VIEWS.get('approvals-video-open')(t)
  const video = t.page.getByRole('dialog', { name: 'Video 2 of 2' }).getByTestId('shot-video')
  assert.ok((await video.evaluate(v => v.currentTime)) > 0, 'the video did not move')
  await t.page.keyboard.press('Tab')
  assert.equal(await video.evaluate(v => document.activeElement === v), true, 'Tab does not reach the video')
  await t.page.keyboard.press('ArrowLeft')
  await video.waitFor()
  await t.page.getByRole('dialog').getByRole('button', { name: 'Previous' }).click()
  await t.page.getByRole('dialog', { name: 'Screenshot 1 of 2' }).getByTestId('shot-image').waitFor()
})

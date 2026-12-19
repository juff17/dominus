import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isMicAllowed } from './permissions.ts'

const own = 'file:///app/index.html'
const asked = { permission: 'media', url: `${own}#board`, isMainFrame: true, kinds: ['audio'], own, isOn: true }

test('only the app’s own page gets the microphone, and only with dictation on', () => {
  assert.equal(isMicAllowed(asked), true)
  assert.equal(isMicAllowed({ ...asked, isOn: false }), false)
  assert.equal(isMicAllowed({ ...asked, url: 'https://example.com/' }), false)
  assert.equal(isMicAllowed({ ...asked, url: 'file:///app/index.html.evil' }), false)
  assert.equal(isMicAllowed({ ...asked, isMainFrame: false }), false)
})

test('the camera, and every other permission, is refused', () => {
  assert.equal(isMicAllowed({ ...asked, kinds: ['audio', 'video'] }), false)
  assert.equal(isMicAllowed({ ...asked, kinds: [] }), false)
  assert.equal(isMicAllowed({ ...asked, kinds: undefined }), false)
  for (const permission of ['geolocation', 'notifications', 'clipboard-read', 'display-capture', 'hid']) assert.equal(isMicAllowed({ ...asked, permission }), false, permission)
})

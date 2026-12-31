import assert from 'node:assert/strict'
import { test } from 'node:test'

import { isAppOf } from './record-usage.ts'

test('only this install’s own app counts, not a test’s copy, its child processes or another Electron app', () => {
  const isApp = isAppOf('/opt/dominus')
  assert.equal(isApp('/opt/dominus/desktop/electron/electron /opt/dominus/desktop/app'), true)
  assert.equal(isApp('/opt/dominus/desktop/node_modules/electron/dist/electron /opt/dominus/desktop --hidden'), true)
  assert.equal(isApp('/opt/dominus/desktop/electron/electron --type=renderer'), false)
  assert.equal(isApp('/w/copy/desktop/node_modules/electron/dist/electron /w/copy/desktop'), false)
  assert.equal(isApp('/usr/bin/chat /opt/dominus/desktop'), false)
})

import assert from 'node:assert/strict'
import { after, test } from 'node:test'

import { until } from '../e2e/ask.mjs'
import { box } from '../fuzz/box.mjs'
import { fromDesktop } from '../fuzz/desktop.mjs'
import '../fuzz/stubs/register.mjs'

const b = box()
Object.assign(process.env, b.env, { DOMINUS_DEV: '', NODE_OPTIONS: '' })
const version = '99.0.0'
let checks = 0
const realFetch = globalThis.fetch
globalThis.fetch = async () => {
  checks++
  return Response.json({ version, url: `https://github.com/acme/dominus/releases/download/v${version}/dominus-${version}-linux-x64.tar.gz`, sha256: 'f'.repeat(64) })
}
const { BrowserWindow, app, seen } = await import('../fuzz/stubs/electron.mjs')
await fromDesktop('main/main.ts')
after(() => {
  app.emit('will-quit')
  globalThis.fetch = realFetch
  b.cleanup()
})

const update = () => seen.handlers.get('app:notices')().update
async function untilShown() {
  await until('the update notice', update)
  assert.deepEqual(update(), { version, isInstalling: false })
}

test('a new release shows when the app starts, and shows again after it is dismissed and the closed window is opened again', async () => {
  await untilShown()
  assert.equal(checks, 1)
  seen.listeners.get('app:dismissUpdate')()
  assert.equal(update(), null)
  BrowserWindow.getAllWindows()[0].close()
  app.emit('second-instance')
  await untilShown()
  assert.equal(checks, 2)
})

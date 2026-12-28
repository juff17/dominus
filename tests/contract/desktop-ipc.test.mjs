import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { after, test } from 'node:test'

import { box } from '../fuzz/box.mjs'
import { fromDesktop } from '../fuzz/desktop.mjs'
import '../fuzz/stubs/register.mjs'

const b = box()
Object.assign(process.env, b.env, { DOMINUS_DEV: '1', NODE_OPTIONS: '' })
const { BrowserWindow, app, clipboard, seen } = await import('../fuzz/stubs/electron.mjs')
const { started } = await import('../fuzz/stubs/child-process.mjs')
await fromDesktop('main/main.ts')
after(() => {
  app.emit('will-quit')
  b.cleanup()
})

const ODD = { toString: 1 }
const [win] = BrowserWindow.getAllWindows()
const event = { sender: win.webContents }

test('a message with an argument of the wrong type is ignored, and never throws in the main process', () => {
  const odd = [['pty:write', ODD, 'x'], ['pty:write', 'a', ODD], ['pty:resize', ODD, 1, 1], ['pty:resize', 'a', '1', 1], ['pty:close', ODD], ['logs:open', 'a', '\ud800'], ['logs:close', ODD], ['hub:widgetFailed', ODD, ODD, ODD, ODD], ['win:show', ODD], ['clipboard:write', ODD]]
  for (const [channel, ...args] of odd) assert.doesNotThrow(() => seen.listeners.get(channel)(event, ...args), `${channel}`)
})

test('a call that is no request, a list for a link, and a terminal with odd arguments are refused', async () => {
  const ask = (channel, ...args) => seen.handlers.get(channel)(event, ...args)
  assert.equal((await ask('api:call', 'GET', [ODD])).body.title, 'not a request')
  assert.equal((await ask('api:upload', ODD, new Uint8Array(1), 'image/png')).body.title, 'not a request')
  assert.equal((await ask('api:upload', '/v1/images', 'text', 'image/png')).body.title, 'not a request')
  assert.equal(await ask('open:url', ['https://a.dev']), 'not a web link')
  const before = started.length
  for (const args of [['a', 'bash', '', 80, 24], ['a', [1], '', 80, 24], ['a', [], '', '80', 24], [ODD, [], '', 80, 24]]) assert.throws(() => ask('pty:open', ...args), /not a terminal/)
  assert.equal(started.length, before)
  assert.deepEqual(seen.opened, [])
})

test('a path that is not absolute is refused, as it would name a file relative to the app’s own folder, and a huge clipboard text is dropped', async () => {
  for (const channel of ['open:path', 'open:reveal', 'open:editor', 'open:file']) for (const path of ['work/a.ts', '../a', '~/a', '']) assert.equal(await seen.handlers.get(channel)(event, path), 'not a path', `${channel} ${path}`)
  seen.listeners.get('clipboard:write')(event, 'x'.repeat(1_000_001))
  assert.deepEqual(seen.opened, [])
})

test('a copied text reaches the clipboard, and a copy the system refuses is logged without the text', async t => {
  const copy = text => seen.listeners.get('clipboard:write')(event, text)
  await copy('first copy')
  assert.deepEqual(seen.opened, [['clipboard', 'first copy']])
  t.mock.method(clipboard, 'writeText', async () => {
    throw new Error('the clipboard is busy')
  })
  await copy('private words')
  const dir = b.env.AGENT_HUB_LOG_DIR
  const logged = readdirSync(dir).map(f => readFileSync(join(dir, f), 'utf8')).join('')
  assert.match(logged, /ERROR desktop: text not copied \{"chars":13,"err":"the clipboard is busy"[,}]/)
  assert.doesNotMatch(logged, /private words/)
})

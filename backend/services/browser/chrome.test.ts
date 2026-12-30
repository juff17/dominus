import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { chromePath } from '../../agents/browser-env.ts'
import { logger } from '../../core/log.ts'
import { awayFromDesktop, chromeArgs, launchChrome, messageReader } from './chrome.ts'

test('Chrome comes from the system, never from a folder an agent can write', () => {
  const asked: string[] = []
  assert.equal(chromePath({}, p => (asked.push(p), false)), null)
  assert.ok(asked.every(p => /^\/(usr|opt|snap)\//.test(p)), asked.join(' '))
})

test('Chrome is driven over a pipe, with no port, and draws at twice the density', () => {
  const args = chromeArgs('/p')
  assert.ok(args.includes('--remote-debugging-pipe'))
  assert.ok(args.includes('--force-device-scale-factor=2'))
  assert.ok(!args.some(a => a.startsWith('--remote-debugging-port') || a === '--no-sandbox'))
})

test('Chrome is the regular one with no window, because sites turn headless Chrome away', () => {
  const args = chromeArgs('/p')
  assert.ok(args.includes('--ozone-platform=headless'))
  assert.ok(!args.some(a => a.startsWith('--headless')))
})

test('Chrome has no desktop bus and no screen, not even wayland-0, which an unset WAYLAND_DISPLAY means', () => {
  const env = awayFromDesktop('/openers', { DISPLAY: ':0', WAYLAND_DISPLAY: 'wayland-0', DBUS_SESSION_BUS_ADDRESS: 'unix:path=/bus', PATH: '/usr/bin', LANG: 'C' })
  assert.deepEqual(env, { PATH: '/openers:/usr/bin', WAYLAND_DISPLAY: 'none', DBUS_SESSION_BUS_ADDRESS: 'disabled:', LANG: 'C' })
})

test('a link for another app goes to an opener that does nothing, never to the desktop', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'chrome-'))
  const program = join(dir, 'chrome')
  const profile = join(dir, 'profile')
  writeFileSync(program, `#!/bin/sh\n{ command -v xdg-open; command -v xdg-email; } > '${dir}/found'\n`, { mode: 0o755 })
  const chrome = launchChrome(program, profile, logger('test'))
  await new Promise<void>(resolve => chrome.listen(() => {}, resolve))
  const found = ['xdg-open', 'xdg-email'].map(name => join(profile, 'openers', name))
  assert.deepEqual(readFileSync(join(dir, 'found'), 'utf8').trim().split('\n'), found)
  for (const path of found) assert.equal(readFileSync(path, 'utf8'), '#!/bin/sh\n')
})

test('pipe messages are split on the zero byte, across chunks', () => {
  const read: string[] = []
  const feed = messageReader(m => read.push(m))
  for (const chunk of ['{"a', '":1}\0{"b":2}\0{', '}\0']) feed(Buffer.from(chunk))
  assert.deepEqual(read, ['{"a":1}', '{"b":2}', '{}'])
})

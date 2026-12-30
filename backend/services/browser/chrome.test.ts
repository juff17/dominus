import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { chromePath } from '../../agents/browser-env.ts'
import { logger } from '../../core/log.ts'
import { DESKTOP_TOOLS, awayFromDesktop, chromeArgs, launchChrome, messageReader } from './chrome.ts'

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

test('Chrome stays open when its last page closes, and WebGL works with no screen', () => {
  const args = chromeArgs('/p')
  assert.ok(args.includes('--no-startup-window'))
  assert.ok(args.every(a => a.startsWith('--')), 'a page to open at start undoes --no-startup-window')
  assert.ok(args.includes('--use-angle=gl-egl'))
})

test('a page can’t wait on a prompt or a print preview that nobody sees', () => {
  const args = chromeArgs('/p')
  assert.ok(args.includes('--deny-permission-prompts'))
  assert.ok(args.includes('--disable-print-preview'))
})

test('Chrome has no desktop bus and no screen, not even wayland-0, which an unset WAYLAND_DISPLAY means', () => {
  const env = awayFromDesktop('/tools', { DISPLAY: ':0', WAYLAND_DISPLAY: 'wayland-0', DBUS_SESSION_BUS_ADDRESS: 'unix:path=/bus', PATH: '/usr/bin', LANG: 'C' })
  assert.deepEqual(env, { PATH: '/tools:/usr/bin', WAYLAND_DISPLAY: 'none', DBUS_SESSION_BUS_ADDRESS: 'disabled:', LANG: 'C' })
})

test('Chrome starts with no way to the desktop: no screen, no bus, and desktop tools that do nothing', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'chrome-'))
  const was = { ...process.env }
  t.after(() => {
    process.env = was
    rmSync(dir, { recursive: true, force: true })
  })
  Object.assign(process.env, { DISPLAY: ':0', WAYLAND_DISPLAY: 'wayland-0', DBUS_SESSION_BUS_ADDRESS: 'unix:path=/bus' })
  const program = join(dir, 'chrome')
  const profile = join(dir, 'profile')
  const said = join(dir, 'said')
  writeFileSync(program, `#!/bin/sh\n{ echo "$DISPLAY|$WAYLAND_DISPLAY|$DBUS_SESSION_BUS_ADDRESS"; ${DESKTOP_TOOLS.map(name => `command -v ${name}`).join('; ')}; } > '${said}'\n`, { mode: 0o755 })
  const chrome = launchChrome(program, profile, logger('test'))
  await new Promise<void>(resolve => chrome.listen(() => {}, resolve))
  const tools = DESKTOP_TOOLS.map(name => join(profile, 'tools', name))
  assert.deepEqual(readFileSync(said, 'utf8').trim().split('\n'), ['|none|disabled:', ...tools])
  for (const path of tools) assert.equal(readFileSync(path, 'utf8'), '#!/bin/sh\nexit 1\n')
})

test('pipe messages are split on the zero byte, across chunks', () => {
  const read: string[] = []
  const feed = messageReader(m => read.push(m))
  for (const chunk of ['{"a', '":1}\0{"b":2}\0{', '}\0']) feed(Buffer.from(chunk))
  assert.deepEqual(read, ['{"a":1}', '{"b":2}', '{}'])
})

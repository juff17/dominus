import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

process.env.AGENT_HUB_SETTINGS = join(mkdtempSync(join(tmpdir(), 'browser-session-')), 'settings.json')
const { launch } = await import('../agents/launch.ts')
import type { LaunchSpec } from '../agents/launch.ts'
import type { Server } from 'node:net'
const { SYSTEM, findChromium } = await import('./chromium.ts')
const { endpointOf, idOfSocket } = await import('./paths.ts')
const { browserFor, newSessionBrowser, withBrowser } = await import('./session.ts')

const settingsOf = (argv: string[]) => JSON.parse(argv[argv.indexOf('--settings') + 1])
const task: LaunchSpec = { kind: 'task', cwd: '/r', prompt: 'p' }

test('a task gets the socket in its settings, and Playwright the same socket as its CDP endpoint', () => {
  const socket = '/run/user/1/agent-hub/browsers/0123456789abcdef.sock'
  const spec = withBrowser(task, () => socket)
  assert.equal(spec.browser, socket)
  const env = settingsOf(launch(spec).argv).env
  assert.equal(env.DOMINUS_BROWSER_SOCKET, socket)
  assert.equal(env.PLAYWRIGHT_MCP_CDP_ENDPOINT, `ws+unix://${socket}:/cdp`)
  assert.equal(endpointOf(socket), env.PLAYWRIGHT_MCP_CDP_ENDPOINT)
})

test('monitors, agents with no chooser and agents with no Chromium get no browser', () => {
  const asked: LaunchSpec = { kind: 'monitor', cwd: '/r', skill: 'pr', target: 'https://github.com/o/r/pull/1' }
  const monitor = withBrowser(asked, () => '/x.sock')
  assert.equal(monitor.browser, undefined)
  assert.equal(settingsOf(launch(monitor).argv).env?.DOMINUS_BROWSER_SOCKET, undefined)
  assert.equal(withBrowser(task).browser, undefined)
  assert.equal(withBrowser(task, () => undefined).browser, undefined)
  assert.equal(newSessionBrowser(() => true, () => false), undefined)
  assert.equal(newSessionBrowser(() => false, () => true), undefined)
  const made = newSessionBrowser(() => true, () => true)
  assert.ok(made && idOfSocket(made), String(made))
  assert.notEqual(made, newSessionBrowser(() => true, () => true), 'each session its own')
})

test('only a socket named for a browser id inside the browsers folder is taken from the environment', () => {
  assert.equal(idOfSocket('/s/0123456789abcdef.sock', '/s'), '0123456789abcdef')
  for (const bad of ['/s/../0123456789abcdef.sock', '/elsewhere/0123456789abcdef.sock', '/s/short.sock', '/s/0123456789abcdef.json']) assert.equal(idOfSocket(bad, '/s'), null, bad)
})

test('Chrome is taken only from where root installs it, before Playwright’s own builds, newest first; snaps are skipped', () => {
  const builds = ['/home/u/.cache/ms-playwright/chromium-1300/chrome-linux64/chrome', '/home/u/.cache/ms-playwright/chromium-1200/chrome-linux64/chrome']
  const list = () => ['chromium-1200', 'chromium-1300', 'chromium_headless_shell-1300', 'ffmpeg-1']
  const real = (p: string) => (p === '/usr/bin/chromium' ? '/snap/chromium/current/usr/lib/chromium-browser/chrome' : p)
  assert.equal(findChromium({ home: '/home/u', runnable: p => p === '/usr/bin/chromium' || builds.includes(p), list, real }), builds[0])
  assert.equal(findChromium({ home: '/home/u', runnable: p => p === '/usr/bin/google-chrome' || builds.includes(p), list, real }), '/usr/bin/google-chrome')
  assert.equal(findChromium({ home: '/home/u', runnable: () => false, list, real }), null)
  assert.ok(SYSTEM.every(p => p.startsWith('/usr/') || p.startsWith('/opt/')), 'never a folder an agent can write')
})

test('an agent’s browser is the live one recorded for its pid, the newest if it has two', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'browser-for-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  mkdirSync(dir, { recursive: true })
  const servers: Server[] = []
  const add = async (id: string, caller: number, host: number, at: number) => {
    const socket = join(dir, `${id}.sock`)
    const s = createServer()
    await new Promise<void>(r => s.listen(socket, r))
    servers.push(s)
    writeFileSync(join(dir, `${id}.json`), JSON.stringify({ id, caller, host, socket, at }))
  }
  t.after(() => {
    for (const s of servers) s.close()
  })
  await add('1111111111111111', 50, 1, 10)
  await add('2222222222222222', 50, 1, 20)
  await add('3333333333333333', 50, 2, 30)
  await add('4444444444444444', 60, 1, 40)
  const alive = (pid: number) => pid === 1
  assert.equal(browserFor(50, dir, alive)?.id, '2222222222222222')
  assert.equal(browserFor(60, dir, alive)?.id, '4444444444444444')
  assert.equal(browserFor(70, dir, alive), null)
  assert.equal(browserFor(0, dir, alive), null)
  writeFileSync(join(dir, '5555555555555555.json'), JSON.stringify({ id: '5555555555555555', caller: 80, host: 1, socket: join(dir, '5555555555555555.sock'), at: 1 }))
  assert.equal(browserFor(80, dir, alive), null, 'no socket there, no browser')
})

import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

import type { Agent } from '../agents/classify.ts'
import type { Terminal } from '../settings/terminal.ts'

const TMP = mkdtempSync(join(tmpdir(), 'navigate-test-'))
after(() => rmSync(TMP, { recursive: true, force: true }))
process.env.XDG_RUNTIME_DIR = TMP
process.env.XDG_STATE_HOME = TMP
process.env.AGENT_HUB_SETTINGS = join(TMP, 'settings.json')
process.env.AGENT_HUB_TABS_SOCKET = 'navigate-test-tabs'
mkdirSync(join(TMP, 'bin'))
writeFileSync(join(TMP, 'bin', 'tmux'), `#!/bin/sh\necho "$@" >> ${join(TMP, 'tmux.calls')}\n`, { mode: 0o755 })
process.env.PATH = `${join(TMP, 'bin')}:${process.env.PATH}`
const { go } = await import('./navigate.ts')

type Handlers = { spawn?: () => void; error?: (err: Error) => void }
function fakeSpawn(fail?: string) {
  const started: { cmd: string; args: string[]; cwd: string }[] = []
  const spawn = (cmd: string, args: string[], opts: { cwd: string }) => {
    started.push({ cmd, args, cwd: opts.cwd })
    const on: Handlers = {}
    const child = {
      on(event: 'spawn' | 'error', fn: never) {
        on[event] = fn
        if (event === 'error' && fail) queueMicrotask(() => on.error?.(new Error(fail)))
        if (event === 'spawn' && !fail) queueMicrotask(() => on.spawn?.())
        return child
      },
      unref() {},
    }
    return child
  }
  return { started, spawn }
}

const konsole: Terminal = { choice: 'installer', name: 'Konsole', path: '/usr/bin/konsole', args: ['-e'], problem: null }
const ghostty: Terminal = { choice: 'ghostty', name: 'Ghostty', path: '/usr/bin/ghostty', args: ['-e'], problem: null }
const pane = { win: 2, session: 'ghostty-2', window: '@5' } as Agent['pane']

test('go: the chosen terminal opens a new window running the attach command, from its path with an argument list', async () => {
  const f = fakeSpawn()
  const bg = { id: 'job-agent', title: 'Job', pane: null, jobId: 'j1' }
  const r = await go(bg, { argv: ['/x/dominus-attach', 'j1'], cwd: '/repo', terminal: konsole, spawn: f.spawn })
  assert.deepEqual(r, { ok: true, message: 'Job, in a new Konsole window' })
  assert.deepEqual(f.started, [{ cmd: '/usr/bin/konsole', args: ['-e', '/x/dominus-attach', 'j1'], cwd: '/repo' }])
})

test('go: arguments with spaces and shell characters stay single arguments', async () => {
  const f = fakeSpawn()
  const odd: Terminal = { choice: 'other', name: 'my term', path: '/opt/my term/run; rm -rf ~', args: ['--x', '$(id)'], problem: null }
  await go({ id: 'a', title: 'A', pane: null, jobId: 'j' }, { argv: ['attach', 'a b'], cwd: '/', terminal: odd, spawn: f.spawn })
  assert.deepEqual(f.started, [{ cmd: '/opt/my term/run; rm -rf ~', args: ['--x', '$(id)', 'attach', 'a b'], cwd: '/' }])
})

test('go: a terminal that is missing starts nothing and says why', async () => {
  const f = fakeSpawn()
  const gone: Terminal = { ...konsole, problem: "/usr/bin/konsole doesn't exist" }
  const r = await go({ id: 'a', title: 'A', pane: null, jobId: 'j' }, { argv: ['x'], cwd: '/', terminal: gone, spawn: f.spawn })
  assert.deepEqual(r, { ok: false, message: "Couldn't open Konsole for A: /usr/bin/konsole doesn't exist" })
  assert.equal(f.started.length, 0)
})

test('go: a terminal that fails to start says why', async () => {
  const f = fakeSpawn('spawn EACCES')
  const r = await go({ id: 'a', title: 'A', pane: null, jobId: 'j' }, { argv: ['x'], cwd: '/', terminal: konsole, spawn: f.spawn })
  assert.deepEqual(r, { ok: false, message: "Couldn't open Konsole for A: spawn EACCES" })
})

test('go: one with no tab and no job has nowhere to go', async () => {
  const f = fakeSpawn()
  assert.deepEqual(await go({ id: 'x', title: 'X', pane: null, jobId: null }, { argv: null, cwd: '/', terminal: konsole, spawn: f.spawn }), { ok: false, message: "X runs outside the layout, so there's nowhere to take you" })
  assert.equal(f.started.length, 0)
})

test('go: with Ghostty chosen and its workspace attached, it switches to the tab', async () => {
  rmSync(join(TMP, 'tmux.calls'), { force: true })
  const f = fakeSpawn()
  const r = await go({ id: 'w', title: 'W', pane, jobId: null }, { argv: ['tmux'], cwd: '/', terminal: ghostty, spawn: f.spawn, attached: async () => true })
  assert.deepEqual(r, { ok: true, raise: true, layout: 'layout-2', message: 'W, in its tab' })
  assert.deepEqual(readFileSync(join(TMP, 'tmux.calls'), 'utf8').split('\n').filter(Boolean), ['-L navigate-test-tabs select-window -t ghostty-2:@5'])
  assert.equal(f.started.length, 0)
})

test('go: a tab opens a new window when Ghostty has no workspace attached, or another terminal is chosen', async () => {
  for (const [terminal, attached] of [
    [ghostty, false],
    [konsole, true],
  ] as const) {
    const f = fakeSpawn()
    const r = await go({ id: 'w', title: 'W', pane, jobId: null }, { argv: ['tmux', 'new-session'], cwd: '/', terminal, spawn: f.spawn, attached: async () => attached })
    assert.equal(r.ok, true)
    assert.deepEqual(f.started, [{ cmd: terminal.path, args: ['-e', 'tmux', 'new-session'], cwd: '/' }])
  }
})

import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

import type { Terminal } from '../../settings/terminal.ts'

const TMP = mkdtempSync(join(tmpdir(), 'navigate-test-'))
after(() => rmSync(TMP, { recursive: true, force: true }))
process.env.XDG_RUNTIME_DIR = TMP
process.env.XDG_STATE_HOME = TMP
process.env.AGENT_HUB_SETTINGS = join(TMP, 'settings.json')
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

const konsole: Terminal = { choice: 'konsole', name: 'Konsole', path: '/usr/bin/konsole', args: ['-e'], problem: null }

test('go: the chosen terminal opens a new window running the attach command, from its path with an argument list', async () => {
  const f = fakeSpawn()
  const bg = { id: 'job-agent', title: 'Job' }
  const r = await go(bg, { argv: ['/x/dominus-attach', 'j1'], cwd: '/repo', terminal: konsole, spawn: f.spawn })
  assert.deepEqual(r, { ok: true, message: 'Job, in a new Konsole window' })
  assert.deepEqual(f.started, [{ cmd: '/usr/bin/konsole', args: ['-e', '/x/dominus-attach', 'j1'], cwd: '/repo' }])
})

test('go: arguments with spaces and shell characters stay single arguments', async () => {
  const f = fakeSpawn()
  const odd: Terminal = { choice: 'other', name: 'my term', path: '/opt/my term/run; rm -rf ~', args: ['--x', '$(id)'], problem: null }
  await go({ id: 'a', title: 'A' }, { argv: ['attach', 'a b'], cwd: '/', terminal: odd, spawn: f.spawn })
  assert.deepEqual(f.started, [{ cmd: '/opt/my term/run; rm -rf ~', args: ['--x', '$(id)', 'attach', 'a b'], cwd: '/' }])
})

test('go: a terminal that is missing starts nothing and says why', async () => {
  const f = fakeSpawn()
  const gone: Terminal = { ...konsole, problem: '/usr/bin/konsole doesn’t exist' }
  const r = await go({ id: 'a', title: 'A' }, { argv: ['x'], cwd: '/', terminal: gone, spawn: f.spawn })
  assert.deepEqual(r, { ok: false, message: 'Couldn’t open Konsole for A: /usr/bin/konsole doesn’t exist' })
  assert.equal(f.started.length, 0)
})

test('go: a terminal that fails to start says why', async () => {
  const f = fakeSpawn('spawn EACCES')
  const r = await go({ id: 'a', title: 'A' }, { argv: ['x'], cwd: '/', terminal: konsole, spawn: f.spawn })
  assert.deepEqual(r, { ok: false, message: 'Couldn’t open Konsole for A: spawn EACCES' })
})

test('go: one with no tab and no job has nowhere to go', async () => {
  const f = fakeSpawn()
  assert.deepEqual(await go({ id: 'x', title: 'X' }, { argv: null, cwd: '/', terminal: konsole, spawn: f.spawn }), { ok: false, message: 'X runs in a terminal Dominus can’t reach, so there’s nowhere to take you' })
  assert.equal(f.started.length, 0)
})

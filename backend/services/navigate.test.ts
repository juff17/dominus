import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

import type { Agent } from '../agents/classify.ts'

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

test('go: a background agent opens the desktop app; one with neither tab nor job has nowhere', async () => {
  const started: string[][] = []
  const spawn = (cmd: string, args: string[]) => {
    started.push([cmd, ...args])
    return { on: () => {}, unref: () => {} }
  }
  const launcher = join(TMP, 'bin', 'tmux')
  const bg = { id: 'job-agent', title: 'Job', pane: null, jobId: 'j1' }
  assert.deepEqual(await go(bg, { launcher, spawn }), { ok: true, message: 'Job, in the Dominus app' })
  assert.deepEqual(started, [[launcher]])
  assert.deepEqual(await go(bg, { launcher: join(TMP, 'no-launcher'), spawn }), { ok: false, message: "Dominus isn't installed (~/.local/bin/dominus is missing): run its installer, or ./install.sh in a checkout" })
  assert.equal(started.length, 1, 'nothing started without the app')
  assert.deepEqual(await go({ id: 'x', title: 'X', pane: null, jobId: null }), { ok: false, message: "X runs outside the layout, so there's nowhere to take you" })
})

test('go: a tab is shown in its own Ghostty window', async () => {
  rmSync(join(TMP, 'tmux.calls'), { force: true })
  const pane = { win: 2, session: 'ghostty-2', window: '@5' } as Agent['pane']
  assert.deepEqual(await go({ id: 'w', title: 'W', pane, jobId: null }), { ok: true, raise: true, layout: 'layout-2', message: 'W, in its tab' })
  assert.deepEqual(readFileSync(join(TMP, 'tmux.calls'), 'utf8').split('\n').filter(Boolean), ['-L navigate-test-tabs select-window -t ghostty-2:@5'])
})

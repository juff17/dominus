import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { RunResult, Runner } from '../../core/proc.ts'
import { TAB_FOLDER_MS, tabFolder, tabSessionOf } from './tab-folder.ts'

const answer =
  (r: Partial<RunResult>, seen: unknown[][] = []): Runner =>
  async (cmd, opts) => {
    seen.push([cmd, opts?.timeout])
    return { ok: true, out: '', err: '', exit: 0, ...r }
  }

test('the active pane’s folder, asked of the tabs socket with the one timeout', async () => {
  const seen: unknown[][] = []
  const folder = await tabFolder({ run: answer({ out: '/p/gad\n' }, seen), socket: 'tabs', session: 'ghostty-2', fallback: '/home' })
  assert.equal(folder, '/p/gad')
  assert.deepEqual(seen, [[['tmux', '-L', 'tabs', 'display', '-p', '-t', 'ghostty-2:', '#{pane_current_path}'], TAB_FOLDER_MS]])
})

test('a failure, an empty answer or no session gives the fallback; only a failure is told', async () => {
  const told: unknown[] = []
  const failed = (why: unknown) => void told.push(why)
  assert.equal(await tabFolder({ run: answer({ ok: false, err: 'no server', exit: 1 }), socket: 's', session: 'x', fallback: '/before', failed }), '/before')
  assert.equal(await tabFolder({ run: answer({ out: '  ' }), socket: 's', session: 'x', fallback: '/before', failed }), '/before')
  assert.equal(await tabFolder({ run: answer({}), socket: 's', session: '', fallback: '/dir', failed }), '/dir')
  assert.equal(told.length, 1)
  assert.deepEqual(told[0], { cmd: ['tmux', '-L', 's', 'display', '-p', '-t', 'x:', '#{pane_current_path}'], err: 'no server', exit: 1 })
})

test('a long complaint is cut by characters, never through an emoji', async () => {
  const told: { err: string }[] = []
  const err = `${'x'.repeat(159)}😀 and more`
  await tabFolder({ run: answer({ ok: false, err, exit: 1 }), socket: 's', session: 'x', fallback: '', failed: why => void told.push(why) })
  assert.equal(told[0].err, `${'x'.repeat(159)}😀`)
  assert.ok(told[0].err.isWellFormed())
})

test('a layout session’s tab session', () => {
  assert.equal(tabSessionOf('layout-3'), 'ghostty-3')
  assert.equal(tabSessionOf('main'), '')
})

import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

import { type Plan, editorArgs, editorOf, editorPlan, launch } from './editor.ts'

const TMP = mkdtempSync(join(tmpdir(), 'editor-test-'))
after(() => rmSync(TMP, { recursive: true, force: true }))
const BIN = join(TMP, 'bin')
mkdirSync(BIN)
for (const name of ['cursor', 'myedit']) writeFileSync(join(BIN, name), '#!/bin/sh\n', { mode: 0o755 })
const REPO = join(TMP, 'repo')
mkdirSync(join(REPO, 'src'), { recursive: true })
writeFileSync(join(REPO, 'src', 'a.ts'), '')

const found = (...have: string[]) => (cmd: string) => (have.includes(cmd) ? `/usr/bin/${cmd}` : '')
const pick = (app: string, command = '') => ({ 'editor.app': app, 'editor.command': command }) as Parameters<typeof editorOf>[0]

test('a listed editor runs the first of its commands on PATH', () => {
  const code = editorOf(pick('code'), found('code'))
  assert.deepEqual([code.name, code.path, code.args, code.problem], ['VS Code', '/usr/bin/code', [], null])
  assert.equal(editorOf(pick('zed'), found('zeditor')).path, '/usr/bin/zeditor')
  assert.match(editorOf(pick('sublime'), found()).problem ?? '', /Sublime Text isn't on PATH \(subl\)/)
})

test('other runs its command, split on spaces, and knows a listed editor by its program', () => {
  const plain = editorOf(pick('other', ' kitty  -e nvim '), found('kitty'))
  assert.deepEqual([plain.name, plain.path, plain.args, plain.app], ['kitty', '/usr/bin/kitty', ['-e', 'nvim'], null])
  const cursor = editorOf(pick('other', join(BIN, 'cursor')))
  assert.equal(cursor.name, 'Cursor')
  assert.equal(cursor.problem, null)
  assert.match(editorOf(pick('other', '')).problem ?? '', /No command is set/)
  assert.match(editorOf(pick('other', 'nothing-here'), found()).problem ?? '', /nothing-here isn't on PATH/)
  assert.match(editorOf(pick('other', join(BIN, 'gone'))).problem ?? '', /doesn't exist/)
})

test('each editor gets its own way of going to a line and choosing a window', () => {
  const of = (app: string, command = '') => editorOf(pick(app, command), found('code', 'zed', 'subl', 'myedit'))
  assert.deepEqual(editorArgs(of('code'), '/r/a.ts', 12, 'default'), ['-g', '/r/a.ts:12'])
  assert.deepEqual(editorArgs(of('code'), '/r', 0, 'reuse'), ['-r', '/r'])
  assert.deepEqual(editorArgs(of('zed'), '/r/a.ts', 3, 'new'), ['-n', '/r/a.ts:3'])
  assert.deepEqual(editorArgs(of('sublime'), '/r', 0, 'reuse'), ['/r'], 'Sublime Text has no reuse')
  assert.deepEqual(editorArgs(of('other', 'myedit --flag'), '/r/a.ts', 12, 'new'), ['--flag', '/r/a.ts'], 'an unknown editor gets only the path')
})

test('a folder opens as its repo or worktree root, a file as itself', async () => {
  const s = { ...pick('code'), 'editor.window': 'default' as const }
  const root = async () => REPO
  const dir = await editorPlan({ dir: join(REPO, 'src') }, s, { find: found('code'), root })
  assert.deepEqual(dir, { name: 'VS Code', cmd: '/usr/bin/code', args: [REPO], target: REPO, titles: ['Visual Studio Code', 'Code - OSS'] })
  const file = join(REPO, 'src', 'a.ts')
  assert.deepEqual((await editorPlan({ file, line: 7 }, s, { find: found('code'), root })) as Plan, { ...(dir as Plan), args: ['-g', `${file}:7`], target: file })
  assert.match(((await editorPlan({ file: join(REPO, 'no.ts') }, s, { root })) as { problem: string }).problem, /no\.ts isn't there/)
  assert.match(((await editorPlan({ dir: join(REPO, 'gone') }, s, { root })) as { problem: string }).problem, /gone isn't there any more/)
})

test('launch says why the editor did not start', async () => {
  const plan: Plan = { name: 'VS Code', cmd: '/usr/bin/code', args: ['/r'], target: '/r', titles: [] }
  const child = (event: 'spawn' | 'error') => () => {
    const c = Object.assign(new EventEmitter(), { unref: () => {} })
    setImmediate(() => (event === 'spawn' ? c.emit('spawn') : c.emit('error', new Error('spawn /usr/bin/code ENOENT'))))
    return c
  }
  assert.equal(await launch(plan, child('spawn')), '')
  assert.equal(await launch(plan, child('error')), 'spawn /usr/bin/code ENOENT')
})

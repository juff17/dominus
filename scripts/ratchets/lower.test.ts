import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { lower, toLower } from './lower.ts'

test('a commit holds the numbers its hook lowered, and leaves other changes out', t => {
  const repo = mkdtempSync(join(tmpdir(), 'lower-'))
  t.after(() => rmSync(repo, { recursive: true, force: true }))
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=a', '-c', 'user.email=a@b.c', ...args], { cwd: repo, encoding: 'utf8', timeout: 60_000 })
  git('init', '-q')
  mkdirSync(join(repo, 'saved'))
  for (const [name, text] of [['waits', 'a.ts 3\nb.ts 1\n'], ['casts', 'a.ts 2\n'], ['notes', 'old\n']] as const) writeFileSync(join(repo, 'saved', `${name}.txt`), text)
  git('add', '.')
  git('commit', '-q', '-m', 'first')

  const hook = join(repo, '.git', 'hooks', 'pre-commit')
  const counts = `new Map([['saved/waits.txt', new Map([['a.ts', 1]])], ['saved/casts.txt', new Map()]])`
  const code = `import { lower } from ${JSON.stringify(join(import.meta.dirname, 'lower.ts'))}\nlower(process.cwd(), ${counts})\n`
  writeFileSync(join(repo, '.git', 'lower.mjs'), code)
  mkdirSync(join(repo, '.git', 'hooks'), { recursive: true })
  writeFileSync(hook, `#!/bin/sh\nexec '${process.execPath}' .git/lower.mjs\n`, { mode: 0o755 })
  writeFileSync(join(repo, 'a.ts'), 'better\n')
  writeFileSync(join(repo, 'saved', 'notes.txt'), 'not staged\n')
  git('add', 'a.ts')
  git('commit', '-q', '-m', 'second')

  assert.equal(git('show', 'HEAD:saved/waits.txt'), 'a.ts 1\n')
  assert.equal(git('show', 'HEAD:saved/casts.txt'), '')
  assert.equal(git('show', 'HEAD:saved/notes.txt'), 'old\n')
  assert.equal(git('status', '--porcelain'), ' M saved/notes.txt\n')
})

test('one count that grew keeps every baseline as it is', () => {
  const dropped = { isOk: true, lines: [], lowered: ['saved/waits.txt', new Map([['a.ts', 1]])] as [string, Map<string, number>] }
  const same = { isOk: true, lines: [] }
  assert.deepEqual(toLower([dropped, same]), new Map([['saved/waits.txt', new Map([['a.ts', 1]])]]))
  assert.deepEqual(toLower([dropped, { isOk: false, lines: [] }]), new Map())
})

test('nothing to lower touches nothing, even outside a repo', () => {
  lower('/nowhere', new Map())
})

test('the hook leaves the baselines alone when lowering would clash with unstaged work', t => {
  const home = mkdtempSync(join(tmpdir(), 'may-lower-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const may = (index: string, pid = '42') => spawnSync(join(import.meta.dirname, 'may-lower.sh'), [pid], { env: { PATH: process.env.PATH, PRE_COMMIT_HOME: home, GIT_INDEX_FILE: index }, timeout: 60_000 }).status
  const patch = (pid: string, path: string) => writeFileSync(join(home, `patch1798830761-${pid}`), `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n`)

  assert.equal(may('.git/index'), 0)
  assert.equal(may(''), 1, 'run by hand, outside a commit')
  assert.equal(may('/repo/.git/index.lock'), 0, 'git commit -a')
  assert.equal(may('/repo/.git/next-index-4711.lock'), 1, 'git commit <path> keeps the old baseline staged')
  patch('42', 'backend/core/own.ts')
  assert.equal(may('.git/index'), 0, 'unstaged work elsewhere')
  patch('42', 'scripts/ratchets/fallback-values.txt')
  assert.equal(may('.git/index'), 1, 'an unstaged baseline')
  assert.equal(may('.git/index', '7'), 0, 'the patch of another commit')
})

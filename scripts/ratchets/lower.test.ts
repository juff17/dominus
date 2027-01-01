import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { lower } from './lower.ts'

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

test('nothing to lower touches nothing, even outside a repo', () => {
  lower('/nowhere', new Map())
})

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { gitAsync } from './diff.ts'
import { headSigs, sigOf } from './viewed.ts'

const dirs: string[] = []
after(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
})

// A push of three files: one changed, one added, one deleted, committed at
// head and the worktree left as head has them.
function pushed() {
  const dir = mkdtempSync(join(tmpdir(), 'viewed-'))
  dirs.push(dir)
  const git = (...a: string[]) => {
    const r = spawnSync('git', ['-C', dir, '-c', 'user.name=Test', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8' })
    if (r.status !== 0) throw new Error(`git ${a.join(' ')}: ${r.stderr}`)
    return r.stdout.trim()
  }
  git('init', '-q', '-b', 'main')
  writeFileSync(join(dir, 'a.txt'), 'one\n')
  writeFileSync(join(dir, 'gone.txt'), 'bye\n')
  git('add', '.')
  git('commit', '-qm', 'Start')
  writeFileSync(join(dir, 'a.txt'), 'two\n')
  mkdirSync(join(dir, 'src'))
  writeFileSync(join(dir, 'src', 'new.txt'), 'new\n')
  unlinkSync(join(dir, 'gone.txt'))
  git('add', '-A')
  git('commit', '-qm', 'Push')
  return { dir, head: git('rev-parse', 'HEAD') }
}
const FILES = [
  { path: 'a.txt', status: 'M' },
  { path: 'src/new.txt', status: 'A' },
  { path: 'gone.txt', status: 'D' },
]

test("a push's files are signed as the Changes tab signs them, while the worktree holds them as the head does", async () => {
  const { dir, head } = pushed()
  const sigs = await headSigs(gitAsync, dir, head, FILES)
  assert.equal(sigs.get('a.txt'), await sigOf(dir, 'a.txt'))
  assert.equal(sigs.get('src/new.txt'), await sigOf(dir, 'src/new.txt'))
  assert.equal(sigs.get('gone.txt'), 'gone')
  // From a folder under the top, paths are still the repo's.
  assert.equal((await headSigs(gitAsync, join(dir, 'src'), head, FILES)).get('src/new.txt'), sigs.get('src/new.txt'))

  // Changed in the worktree since, or deleted and back untracked: no sig,
  // so no mark counts or can be made.
  writeFileSync(join(dir, 'a.txt'), 'three\n')
  writeFileSync(join(dir, 'gone.txt'), 'back\n')
  const after = await headSigs(gitAsync, dir, head, FILES)
  assert.equal(after.has('a.txt'), false)
  assert.equal(after.has('gone.txt'), false)
  assert.equal(after.get('src/new.txt'), sigs.get('src/new.txt'))
})

test("a head git can't read is git's complaint", async () => {
  const { dir } = pushed()
  await assert.rejects(headSigs(gitAsync, dir, 'f'.repeat(40), FILES))
})

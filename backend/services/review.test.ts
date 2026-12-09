import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { reviewChecker } from './review.ts'
import { markAllViewed, markViewed, sigOf, viewedOf } from './viewed.ts'

const dirs: string[] = []
after(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
})
const temp = (prefix: string) => {
  const d = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(d)
  return d
}

// A repo on main with one commit, and a branch that changed one file and
// added another, not yet committed.
function repo() {
  const dir = temp('review-')
  const git = (...a: string[]) => {
    const r = spawnSync('git', ['-C', dir, '-c', 'user.name=Test', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8' })
    if (r.status !== 0) throw new Error(`git ${a.join(' ')}: ${r.stderr}`)
  }
  git('init', '-q', '-b', 'main')
  writeFileSync(join(dir, 'a.txt'), 'one\n')
  git('add', '.')
  git('commit', '-qm', 'Start')
  git('switch', '-qc', 'feature')
  writeFileSync(join(dir, 'a.txt'), 'two\n')
  git('commit', '-qam', 'Two')
  writeFileSync(join(dir, 'new.txt'), 'new\n')
  return dir
}

test('a finished agent has every changed file to review until each is viewed as it is now', async () => {
  const cwd = repo()
  const marks = temp('viewed-')
  let clock = 1000
  const checker = reviewChecker({ dir: marks, now: () => clock })
  const check = async (since = 1) => {
    checker.refresh([{ id: 's1', cwd, since }], clock)
    await checker.settled()
    return checker.get('s1')
  }
  assert.deepEqual(await check(), { left: 2, at: 0 })

  markViewed(marks, 's1', 'a.txt', await sigOf(cwd, 'a.txt'))
  assert.equal((await check())?.left, 1)
  markViewed(marks, 's1', 'new.txt', await sigOf(cwd, 'new.txt'))
  const all = await check()
  assert.equal(all?.left, 0)
  assert.ok(all && all.at > 0)

  // Changed since it was viewed: to review again. Nothing says so but the
  // file, so it's read again once `every` has passed.
  writeFileSync(join(cwd, 'a.txt'), 'three\n')
  assert.equal((await check())?.left, 0)
  clock += 60_000
  assert.equal((await check())?.left, 1)

  // A mark taken off counts at once.
  markViewed(marks, 's1', 'new.txt', null)
  assert.deepEqual(Object.keys(viewedOf(marks, 's1')), ['a.txt'])
  assert.equal((await check(2))?.left, 2)
})

test('a folder that is not a repo has nothing to review, and one that is gone keeps the last answer', async () => {
  const marks = temp('viewed-')
  const plain = temp('plain-')
  const checker = reviewChecker({ dir: marks })
  checker.refresh([{ id: 's1', cwd: plain, since: 1 }], 0)
  await checker.settled()
  assert.deepEqual(checker.get('s1'), { left: 0, at: 0 })
  checker.refresh([{ id: 's1', cwd: join(plain, 'gone'), since: 2 }], 0)
  await checker.settled()
  assert.deepEqual(checker.get('s1'), { left: 0, at: 0 })
  // An agent no longer listed is forgotten.
  checker.refresh([], 0)
  assert.equal(checker.get('s1'), null)
})

test('a path is only ever a key in the marks', () => {
  const marks = temp('viewed-')
  markViewed(marks, 's1', '__proto__', 'file:x')
  markViewed(marks, 's1', 'constructor', 'file:y')
  const v = viewedOf(marks, 's1')
  assert.equal(v.__proto__, 'file:x')
  assert.equal(v.constructor, 'file:y')
  assert.equal(viewedOf(marks, 'nobody').toString, undefined)
})

test('several files are marked in one write, and a null takes one off', () => {
  const marks = temp('viewed-')
  markViewed(marks, 's1', 'kept.txt', 'file:k')
  markAllViewed(
    marks,
    's1',
    new Map([
      ['a.txt', 'file:a'],
      ['b.txt', 'file:b'],
    ]),
  )
  assert.deepEqual({ ...viewedOf(marks, 's1') }, { 'kept.txt': 'file:k', 'a.txt': 'file:a', 'b.txt': 'file:b' })
  markAllViewed(
    marks,
    's1',
    new Map([
      ['a.txt', null],
      ['b.txt', null],
    ]),
  )
  assert.deepEqual({ ...viewedOf(marks, 's1') }, { 'kept.txt': 'file:k' })
})

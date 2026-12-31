import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { gitAsync } from './diff.ts'
import { reviewChecker } from './review.ts'
import { markAllViewed, sigOf, viewedOf } from './viewed.ts'

const dirs: string[] = []
after(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
})
const temp = (prefix: string) => {
  const d = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(d)
  return d
}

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

  markAllViewed(marks, 's1', new Map([['a.txt', await sigOf(cwd, 'a.txt')]]))
  assert.equal((await check())?.left, 1)
  markAllViewed(marks, 's1', new Map([['new.txt', await sigOf(cwd, 'new.txt')]]))
  const all = await check()
  assert.equal(all?.left, 0)
  assert.ok(all && all.at > 0)

  writeFileSync(join(cwd, 'a.txt'), 'three\n')
  assert.equal((await check())?.left, 0)
  clock += 60_000
  assert.equal((await check())?.left, 1)

  markAllViewed(marks, 's1', new Map([['new.txt', null]]))
  assert.deepEqual(Object.keys(viewedOf(marks, 's1')), ['a.txt'])
  assert.equal((await check(2))?.left, 2)
})

test('a resting agent’s changes are read once a minute, and at once when it works again or a file is viewed', async () => {
  const cwd = repo()
  const marks = temp('viewed-')
  let clock = 1000
  let reads = 0
  const git: typeof gitAsync = (...args) => {
    reads++
    return gitAsync(...args)
  }
  const checker = reviewChecker({ dir: marks, git, now: () => clock })
  const readsAt = async (at: number, since = 1): Promise<boolean> => {
    clock = at
    const before = reads
    checker.refresh([{ id: 's1', cwd, since }], clock)
    await checker.settled()
    return reads > before
  }
  assert.equal(await readsAt(1000), true)
  assert.equal(await readsAt(60_999), false, 'each read runs several git commands, and with many resting agents that is most of what Dominus spends')
  assert.equal(await readsAt(61_000), true)
  assert.equal(await readsAt(62_000, 2), true, 'it worked again')
  markAllViewed(marks, 's1', new Map([['a.txt', 'x']]))
  assert.equal(await readsAt(63_000, 2), true, 'a file was viewed')
  assert.equal(await readsAt(64_000, 2), false)
})

test('a read that failed is tried again after 10 seconds, not a minute', async () => {
  const cwd = repo()
  let clock = 1000
  let isBroken = true
  const git: typeof gitAsync = async (...args) => {
    if (isBroken) throw new Error('git took too long')
    return gitAsync(...args)
  }
  const checker = reviewChecker({ dir: temp('viewed-'), git, now: () => clock })
  const check = async () => {
    checker.refresh([{ id: 's1', cwd, since: 1 }], clock)
    await checker.settled()
    return checker.get('s1')?.left
  }
  assert.equal(await check(), undefined)
  isBroken = false
  clock += 9_999
  assert.equal(await check(), undefined)
  clock += 1
  assert.equal(await check(), 2)
})

test('a mark written while the changes are read is counted on the next refresh, not left stale until the next full check', async () => {
  const cwd = repo()
  const marks = temp('viewed-')
  const sig = await sigOf(cwd, 'a.txt')
  let isMarked = false
  const git = async (at: string, args: string[]): Promise<string> => {
    const out = await gitAsync(at, args)
    if (!isMarked) {
      isMarked = true
      markAllViewed(marks, 's1', new Map([['a.txt', sig]]))
    }
    return out
  }
  const checker = reviewChecker({ dir: marks, git, now: () => 1000 })
  const check = async () => {
    checker.refresh([{ id: 's1', cwd, since: 1 }], 1000)
    await checker.settled()
    return checker.get('s1')?.left
  }
  await check()
  assert.equal(await check(), 1, 'Take the marks’ stamp before reading the marks. Taken after, a mark written in between counts as seen, and the review count stays stale until the next full check.')
})

test('a folder that is not a repo has nothing to review, and one that is gone keeps the last answer', async () => {
  const marks = temp('viewed-')
  const plain = temp('plain-')
  const checker = reviewChecker({ dir: marks })
  checker.refresh([{ id: 's1', cwd: plain, since: 1 }], 0)
  await checker.settled()
  assert.deepEqual(checker.get('s1'), { left: 0, at: 0 })
  checker.refresh([{ id: 's1', cwd: repo(), since: 2 }], 0)
  await checker.settled()
  assert.equal(checker.get('s1')?.left, 2)
  checker.refresh([{ id: 's1', cwd: join(plain, 'gone'), since: 3 }], 0)
  await checker.settled()
  assert.equal(checker.get('s1')?.left, 2)
  checker.refresh([], 0)
  assert.equal(checker.get('s1'), null)
})

test('a path is only ever a key in the marks', () => {
  const marks = temp('viewed-')
  markAllViewed(marks, 's1', new Map([['__proto__', 'file:x']]))
  markAllViewed(marks, 's1', new Map([['constructor', 'file:y']]))
  const v = viewedOf(marks, 's1')
  assert.equal(v.__proto__, 'file:x')
  assert.equal(v.constructor, 'file:y')
  assert.equal(viewedOf(marks, 'nobody').toString, undefined)
})

test('several files are marked in one write, and a null takes one off', () => {
  const marks = temp('viewed-')
  markAllViewed(marks, 's1', new Map([['kept.txt', 'file:k']]))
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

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

const gitIn = (dir: string) => (...a: string[]) => {
  const r = spawnSync('git', ['-C', dir, '-c', 'user.name=Test', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8' })
  if (r.status !== 0) throw new Error(`git ${a.join(' ')}: ${r.stderr}`)
}

function repo() {
  const dir = temp('review-')
  const git = gitIn(dir)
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

test('files viewed before a /clear are not left to review after it', async () => {
  const cwd = repo()
  const marks = temp('viewed-')
  const checker = reviewChecker({ dir: marks })
  markAllViewed(marks, 's1', new Map([['a.txt', await sigOf(cwd, 'a.txt')]]))
  checker.refresh([{ id: 's2', formerIds: ['s1'], cwd, since: 1 }], 1000)
  await checker.settled()
  const review = checker.get('s2')
  assert.equal(review?.left, 1)
  assert.ok((review?.at ?? 0) > 0)
})

function counted(cwd: string) {
  const marks = temp('viewed-')
  let clock = 1000
  let calls = 0
  const git: typeof gitAsync = (...args) => {
    calls++
    return gitAsync(...args)
  }
  const checker = reviewChecker({ dir: marks, git, now: () => clock })
  const after = async (ms: number, { since = 1, isMoving = false } = {}): Promise<number> => {
    clock += ms
    const before = calls
    checker.refresh([{ id: 's1', cwd, since, isMoving }], clock)
    await checker.settled()
    return calls - before
  }
  return { marks, after, left: () => checker.get('s1')?.left }
}
const MINUTE = 60_000

test('a resting agent whose repo stays as it is runs git every five minutes, not every minute', async () => {
  const { after, left } = counted(repo())
  const first = await after(0)
  assert.ok(first >= 10, `one read of the changes is ${first} git commands`)
  const minutes: number[] = []
  for (let i = 0; i < 10; i++) minutes.push(await after(MINUTE))
  assert.deepEqual(minutes, [0, 0, 0, 0, first, 0, 0, 0, 0, first], 'with many resting agents these git commands are most of what Dominus spends')
  assert.equal(left(), 2)
})

test('an agent that worked again is read at once, and a viewed file counts at once without git', async () => {
  const cwd = repo()
  const { marks, after, left } = counted(cwd)
  await after(0)
  writeFileSync(join(cwd, 'more.txt'), 'more\n')
  assert.ok((await after(1000, { since: 2 })) > 0)
  assert.equal(left(), 3)
  markAllViewed(marks, 's1', new Map([['a.txt', await sigOf(cwd, 'a.txt')]]))
  assert.equal(await after(1000, { since: 2 }), 0)
  assert.equal(left(), 2)
})

test('whatever moves the repo of a resting agent is read within the minute', async () => {
  const main = repo()
  const cwd = join(temp('linked-'), 'tree')
  gitIn(main)('worktree', 'add', '-q', '-b', 'side', cwd, 'main')
  const inMain = gitIn(main)
  const inTree = gitIn(cwd)
  inMain('update-ref', 'refs/remotes/origin/main', 'main')
  for (const at of [main, cwd]) {
    const git = gitIn(at)
    const trunk = at === main ? 'trunk' : 'next'
    const { after } = counted(at)
    await after(0)
    const moves: [string, () => void][] = [
      ['a file staged', () => (writeFileSync(join(at, 'b.txt'), 'b\n'), git('add', 'b.txt'))],
      ['a commit', () => git('commit', '-qm', 'B')],
      ['a branch with the same files', () => git('switch', '-qc', at === main ? 'other' : 'another')],
      ['main moved', () => git('update-ref', 'refs/heads/main', 'HEAD')],
      ['origin’s main moved', () => git('update-ref', 'refs/remotes/origin/main', 'HEAD')],
      ['the branch moved from another worktree', () => (at === main ? inTree : inMain)('update-ref', `refs/heads/${at === main ? 'other' : 'another'}`, 'feature~1')],
      ['the refs packed', () => git('pack-refs', '--all')],
      ['a filter set', () => git('config', 'core.autocrlf', at === main ? 'input' : 'false')],
      ['a path ignored', () => writeFileSync(join(main, '.git/info/exclude'), at === main ? 'new.txt\n' : 'b.txt\n')],
      ['origin’s main branch is another', () => (git('update-ref', `refs/remotes/origin/${trunk}`, 'HEAD'), git('symbolic-ref', 'refs/remotes/origin/HEAD', `refs/remotes/origin/${trunk}`))],
      ['that other branch moved', () => git('update-ref', `refs/remotes/origin/${trunk}`, 'HEAD~1')],
    ]
    for (const [what, move] of moves) {
      move()
      assert.ok((await after(MINUTE)) > 0, `${what} in ${at === main ? 'the checkout' : 'a worktree'}`)
      assert.equal(await after(MINUTE), 0, `once after ${what}`)
    }
    git('symbolic-ref', '--delete', 'refs/remotes/origin/HEAD')
  }
})

test('a file changed by hand counts within the minute when it was listed, and within five minutes when it is new', async () => {
  const cwd = repo()
  const { marks, after, left } = counted(cwd)
  markAllViewed(marks, 's1', new Map([['a.txt', await sigOf(cwd, 'a.txt')], ['new.txt', await sigOf(cwd, 'new.txt')]]))
  await after(0)
  assert.equal(left(), 0)
  writeFileSync(join(cwd, 'a.txt'), 'by hand\n')
  writeFileSync(join(cwd, 'hand.txt'), 'by hand\n')
  await after(MINUTE)
  assert.equal(left(), 1)
  await after(4 * MINUTE)
  assert.equal(left(), 2)
})

test('while another agent works in the same folder, and once after it stops, the changes are read every minute', async () => {
  const cwd = repo()
  const { after, left } = counted(cwd)
  await after(0)
  assert.ok((await after(MINUTE, { isMoving: true })) > 0)
  assert.ok((await after(MINUTE, { isMoving: true })) > 0)
  writeFileSync(join(cwd, 'theirs.txt'), 'x\n')
  assert.ok((await after(MINUTE)) > 0)
  assert.equal(left(), 3)
  assert.equal(await after(MINUTE), 0)
  await after(1000, { isMoving: true })
  writeFileSync(join(cwd, 'short.txt'), 'x\n')
  await after(MINUTE)
  assert.equal(left(), 4, 'it worked for a moment between two checks')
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

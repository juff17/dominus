import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { after, test } from 'node:test'
import { git as sh } from '../../tests/fixtures/proposals/fake-forge.ts'
import { type Git, git } from '../core/git.ts'
import { branchAt } from '../core/repos.ts'
import { startIn } from './folders.ts'
import { type LeavingTree, type RemovalWorld, deleteRest, finishRemovals, removeWorktree } from './remove-worktree.ts'

const root = realpathSync(mkdtempSync(join(tmpdir(), 'remove-worktree-')))
after(() => rmSync(root, { recursive: true, force: true }))
const quiet = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} }

const lostAt = async (path: string): Promise<string[] | null> => {
  const r = await git(path, ['status', '--porcelain'])
  return r.ok ? r.out.split('\n').filter(Boolean) : null
}

let n = 0
function made(name = 'AB-9-fix') {
  const dir = join(root, `case-${++n}`)
  const repo = join(dir, 'app')
  mkdirSync(repo, { recursive: true })
  sh(repo, 'init', '-q')
  writeFileSync(join(repo, 'a.txt'), 'a\n')
  sh(repo, 'add', 'a.txt')
  sh(repo, 'commit', '-q', '-m', 'first')
  const trees = join(repo, '.claude', 'worktrees')
  const path = join(trees, name)
  sh(repo, 'worktree', 'add', '-q', '-b', name, path, 'HEAD')
  const w: RemovalWorld = { git, removals: join(dir, 'removals'), log: quiet }
  const tree: LeavingTree = { repo, path, branch: name, lostAt, isUsed: () => false }
  const list = () => sh(repo, 'worktree', 'list', '--porcelain')
  return { repo, path, trees, w, tree, list, isWhole: () => existsSync(join(path, 'a.txt')) && branchAt(list(), path) === name && readdirSync(trees).length === 1 && sh(path, 'status', '--porcelain') === '' }
}

const during = (step: string, act: () => unknown, before = true): Git => async (cwd, args) => {
  if (before && args.includes(step)) await act()
  const r = await git(cwd, args)
  if (!before && args.includes(step)) await act()
  return r
}

test('a worktree leaves its place, git’s list and its branch at once, and its files go after', async () => {
  const m = made('feature/AB-9')
  const r = await removeWorktree(m.tree, m.w)
  assert.ok(r.kind === 'removed', JSON.stringify(r))
  assert.equal(r.branchErr, '')
  assert.ok(!existsSync(m.path))
  assert.equal(m.list().match(/^worktree /gm)?.length, 1)
  assert.equal(sh(m.repo, 'branch', '--list', 'feature/AB-9'), '')
  assert.ok(existsSync(join(r.rest, 'a.txt')))
  assert.equal(await deleteRest(r.rest, quiet), '')
  assert.ok(!existsSync(r.rest))
  assert.ok(existsSync(join(m.repo, 'a.txt')))
})

test('work written after the check, or a session that came in, puts the worktree back whole', async () => {
  const wrote = made()
  const git1 = during('move', () => writeFileSync(join(wrote.path, 'late.txt'), 'late\n'))
  assert.deepEqual(await removeWorktree(wrote.tree, { ...wrote.w, git: git1 }), { kind: 'lost', lost: ['?? late.txt'] })
  assert.equal(readFileSync(join(wrote.path, 'late.txt'), 'utf8'), 'late\n')
  assert.equal(branchAt(wrote.list(), wrote.path), 'AB-9-fix')
  assert.equal(sh(wrote.path, 'status', '--porcelain'), '?? late.txt')

  const came = made('feature/AB-9')
  let isUsed = false
  const git2 = during('move', () => (isUsed = true))
  assert.deepEqual(await removeWorktree({ ...came.tree, isUsed: () => isUsed }, { ...came.w, git: git2 }), { kind: 'used' })
  assert.ok(existsSync(join(came.path, 'a.txt')))
  assert.equal(branchAt(came.list(), came.path), 'feature/AB-9')

  const switched = made()
  assert.deepEqual(await removeWorktree(switched.tree, { ...switched.w, git: during('move', () => sh(switched.path, 'checkout', '-q', '-b', 'other')) }), { kind: 'used' })
  assert.equal(branchAt(switched.list(), switched.path), 'other')
})

test('a locked worktree, one git can’t unregister and the main checkout stay whole', async () => {
  const locked = made()
  sh(locked.repo, 'worktree', 'lock', locked.path)
  const r = await removeWorktree(locked.tree, locked.w)
  assert.ok(r.kind === 'failed' && /locked/.test(r.err), JSON.stringify(r))
  assert.ok(locked.isWhole())

  const late = made()
  const lockLate = during('move', () => sh(late.repo, 'worktree', 'lock', join(late.trees, readdirSync(late.trees)[0])), false)
  assert.equal((await removeWorktree(late.tree, { ...late.w, git: lockLate })).kind, 'failed')
  assert.ok(late.isWhole())

  const main = made()
  assert.equal((await removeWorktree({ ...main.tree, path: main.repo }, main.w)).kind, 'failed')
  assert.ok(existsSync(join(main.repo, 'a.txt')) && main.isWhole())
})

test('a branch that got a commit from elsewhere stays', async () => {
  const m = made()
  const newer = sh(m.repo, 'commit-tree', '-p', 'HEAD', '-m', 'newer', 'HEAD^{tree}')
  const r = await removeWorktree(m.tree, { ...m.w, git: during('remove', () => sh(m.repo, 'update-ref', 'refs/heads/AB-9-fix', newer)) })
  assert.deepEqual([r.kind, r.kind === 'removed' && r.branchErr], ['removed', 'it has newer commits'])
  assert.equal(sh(m.repo, 'rev-parse', 'AB-9-fix'), newer)
})

test('of two removals of one worktree only one runs, and two in one repo both end well', async () => {
  const m = made()
  const other = join(m.trees, 'AB-10')
  sh(m.repo, 'worktree', 'add', '-q', '-b', 'AB-10', other, 'HEAD')
  const all = await Promise.all([removeWorktree(m.tree, m.w), removeWorktree(m.tree, m.w), removeWorktree({ ...m.tree, path: other, branch: 'AB-10' }, m.w)])
  assert.deepEqual(all.map(r => r.kind), ['removed', 'used', 'removed'])
  assert.ok(!existsSync(m.path) && !existsSync(other))
})

test('a start and a removal in one folder never cross', async () => {
  const m = made()
  const inside = join(m.path, 'src')
  let begun = false
  let refused: unknown = 'not asked'
  const asks = during('move', async () => (refused = await startIn(inside, async () => (begun = true), () => ({ isOk: true, jobId: 'j' }))))
  assert.equal((await removeWorktree(m.tree, { ...m.w, git: asks })).kind, 'removed')
  assert.deepEqual([refused, begun], [null, false], 'a start while the worktree goes')

  const busy = made()
  const { promise, resolve } = Promise.withResolvers<string>()
  const start = startIn(busy.path, () => promise, jobId => ({ isOk: true, jobId }))
  assert.deepEqual(await removeWorktree(busy.tree, busy.w), { kind: 'used' }, 'while an agent starts')
  resolve('job-1')
  await start
  assert.deepEqual(await removeWorktree(busy.tree, busy.w), { kind: 'used' }, 'until the agent is listed')
  assert.deepEqual(await removeWorktree({ ...busy.tree, own: { jobId: 'job-1', before: 0 } }, busy.w), { kind: 'used' }, 'the closing agent, opened again since')
  assert.ok(busy.isWhole())
  assert.equal((await removeWorktree({ ...busy.tree, own: { jobId: 'job-1', before: Date.now() + 1 } }, busy.w)).kind, 'removed', 'the closing agent’s own start')

  const failed = made()
  await startIn(failed.path, async () => '', jobId => ({ isOk: false, jobId }))
  assert.equal((await removeWorktree(failed.tree, failed.w)).kind, 'removed', 'a start that failed holds nothing')
})

test('a worktree whose place was taken meanwhile keeps its files, and says where', async () => {
  const m = made()
  const git = during('move', () => {
    writeFileSync(join(m.trees, readdirSync(m.trees)[0], 'late.txt'), 'late\n')
    mkdirSync(m.path)
    writeFileSync(join(m.path, 'new.txt'), 'new\n')
  }, false)
  const r = await removeWorktree(m.tree, { ...m.w, git })
  const moved = join(m.trees, readdirSync(m.trees).find(f => f.startsWith('.removing-')) ?? '')
  assert.ok(r.kind === 'failed' && r.err.includes(`its files are safe in ${moved}`), JSON.stringify(r))
  assert.equal(readFileSync(join(moved, 'late.txt'), 'utf8'), 'late\n')
  assert.equal(readFileSync(join(m.path, 'new.txt'), 'utf8'), 'new\n')
  await finishRemovals(m.w)
  assert.ok(existsSync(join(moved, 'late.txt')) && existsSync(join(m.path, 'new.txt')))
  rmSync(m.path, { recursive: true })
  await finishRemovals(m.w)
  assert.equal(readFileSync(join(m.path, 'late.txt'), 'utf8'), 'late\n')
  assert.equal(branchAt(m.list(), m.path), 'AB-9-fix')
  assert.deepEqual(readdirSync(m.w.removals), [])
})

async function cutOff(m: ReturnType<typeof made>, step: string, before: boolean): Promise<void> {
  const stopped = new Error('stopped')
  const git: Git = (cwd, args) => during(step, () => Promise.reject(stopped), before)(cwd, args)
  assert.equal((await removeWorktree(m.tree, { ...m.w, git })).kind, 'failed')
  assert.equal(readdirSync(m.w.removals).filter(f => f.endsWith('.json')).length, 1)
}

test('a removal cut off before it was sure is undone at the next start', async () => {
  const moved = made('feature/AB-9')
  await cutOff(moved, 'move', false)
  assert.ok(!existsSync(moved.path))
  await finishRemovals(moved.w)
  assert.ok(existsSync(join(moved.path, 'a.txt')))
  assert.equal(branchAt(moved.list(), moved.path), 'feature/AB-9')
  assert.deepEqual(readdirSync(moved.w.removals), [])

  const halfMoved = made()
  await cutOff(halfMoved, 'move', true)
  renameSync(halfMoved.path, join(halfMoved.trees, '.removing-abc123-AB-9-fix'))
  await finishRemovals(halfMoved.w)
  assert.ok(halfMoved.isWhole())
})

test('a removal cut off while it deleted is finished at the next start', async () => {
  for (const before of [true, false]) {
    const m = made()
    // ast-grep-ignore: await-in-loop
    await cutOff(m, 'remove', before)
    const [rest] = readdirSync(m.trees)
    assert.match(rest, /^\.removed-/)
    rmSync(join(m.trees, rest, '.git'))
    // ast-grep-ignore: await-in-loop
    await finishRemovals(m.w)
    assert.deepEqual(readdirSync(m.trees), [])
    assert.equal(m.list().match(/^worktree /gm)?.length, 1)
    assert.deepEqual(readdirSync(m.w.removals), [])
  }
})

test('finishing leaves every other folder alone, whatever the saved file says', async () => {
  const m = made()
  const outside = join(root, `outside-${n}`)
  mkdirSync(outside)
  writeFileSync(join(outside, 'mine.txt'), 'mine\n')
  const odd = ['.removed-mine', '.removing-zzzzzz-x', '.removing-abc123-..%2F..%2Fescaped', '.removing-abc123-%E0%A4%A']
  for (const name of odd) mkdirSync(join(m.trees, name))
  symlinkSync(outside, join(m.trees, '.removed-abc123-link'))
  await cutOff(m, 'move', true)
  writeFileSync(join(m.w.removals, 'forged.json'), JSON.stringify({ repo: outside }))
  await finishRemovals(m.w)
  assert.deepEqual(readdirSync(m.trees).sort(), [...odd, 'AB-9-fix'].sort())
  assert.ok(existsSync(join(outside, 'mine.txt')) && existsSync(join(m.path, 'a.txt')))
  assert.ok(!existsSync(join(m.repo, 'escaped')) && !existsSync(join(m.w.removals, 'forged.json')))
  assert.match(await deleteRest(m.path, quiet), /is not a removed worktree/)
  assert.ok(existsSync(m.path))
})

test('files that can’t be deleted are said, and tried again later', async t => {
  const m = made()
  const r = await removeWorktree(m.tree, m.w)
  assert.ok(r.kind === 'removed')
  const shut = join(r.rest, 'shut')
  mkdirSync(shut)
  writeFileSync(join(shut, 'x'), '')
  chmodSync(shut, 0o500)
  t.after(() => existsSync(shut) && chmodSync(shut, 0o700))
  assert.match(await deleteRest(r.rest, quiet), /Permission denied/)
  await finishRemovals(m.w)
  assert.deepEqual([readdirSync(m.trees), readdirSync(m.w.removals).length], [[basename(r.rest)], 1])
  chmodSync(shut, 0o700)
  await finishRemovals(m.w)
  assert.deepEqual([readdirSync(m.trees), readdirSync(m.w.removals)], [[], []])
})

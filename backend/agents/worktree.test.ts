import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { type Runner, run } from '../core/proc.ts'
import { newWorktree, reopenWorktree, ticketWorktree } from './worktree.ts'

const log = { info: () => {}, warn: () => {}, error: () => {} }
const io = { run, log }

const RAN_CONFIG = "Making a worktree ran something from the checkout's config, or the branch tracks origin. Pass --upload-pack=git-upload-pack on the command line, because git takes the repo's own uploadpack over -c and agents can write that config, and keep --no-track so a bare git push can't go to the default branch."

async function git(repo: string, ...args: string[]): Promise<string> {
  const r = await run(['git', '-C', repo, ...args])
  assert.ok(r.ok, r.err)
  return r.out.trim()
}

async function repoWithCommit(t: { after: (fn: () => void) => void }): Promise<string> {
  const repo = realpathSync(mkdtempSync(join(tmpdir(), 'worktree-test-')))
  t.after(() => rmSync(repo, { recursive: true, force: true }))
  await git(repo, 'init', '-q', '-b', 'main')
  await git(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'first')
  return repo
}

test('a new worktree takes the next free name when one is taken', async t => {
  const repo = await repoWithCommit(t)
  const first = await newWorktree(io, repo, 'fix-it', dir => `worktree-${dir}`)
  assert.deepEqual(first, { path: join(repo, '.claude', 'worktrees', 'fix-it'), branch: 'worktree-fix-it' })
  const second = await newWorktree(io, repo, 'fix-it', dir => `worktree-${dir}`)
  assert.deepEqual(second, { path: join(repo, '.claude', 'worktrees', 'fix-it-2'), branch: 'worktree-fix-it-2' })
})

test("a ticket's worker gets a new branch named for it when there's no earlier work", async t => {
  const repo = await repoWithCommit(t)
  const made = await ticketWorktree(io, repo, 'AB-21', 'AB-21-let-propose-comment')
  assert.deepEqual(made, { path: join(repo, '.claude', 'worktrees', 'AB-21-let-propose-comment'), branch: 'AB-21-let-propose-comment', found: false })
  assert.equal(await git(join(repo, '.claude', 'worktrees', 'AB-21-let-propose-comment'), 'branch', '--show-current'), 'AB-21-let-propose-comment')
})

test("a ticket's earlier worktree is reused, and its branch is found in any case but not inside a longer key", async t => {
  const repo = await repoWithCommit(t)
  await git(repo, 'worktree', 'add', '-q', '-b', 'AB-210-other', join(repo, '.claude', 'worktrees', 'AB-210-other'))
  const path = join(repo, '.claude', 'worktrees', 'earlier')
  await git(repo, 'worktree', 'add', '-q', '-b', 'ab-21-earlier', path)
  assert.deepEqual(await ticketWorktree(io, repo, 'AB-21', 'AB-21-new'), { path, branch: 'ab-21-earlier', found: true })
})

test("a ticket's branch without a worktree gets one, and a reviewer with nothing to review gets null", async t => {
  const repo = await repoWithCommit(t)
  assert.equal(await ticketWorktree(io, repo, 'AB-21', null), null)
  await git(repo, 'branch', 'AB-21-done')
  const made = await ticketWorktree(io, repo, 'AB-21', null)
  assert.deepEqual(made, { path: join(repo, '.claude', 'worktrees', 'AB-21-done'), branch: 'AB-21-done', found: true })
})

test("a branch name with a slash gets a flat folder, and the next free one when that is taken", async t => {
  const repo = await repoWithCommit(t)
  await git(repo, 'branch', 'feature/AB-21-done')
  mkdirSync(join(repo, '.claude', 'worktrees', 'feature-AB-21-done'), { recursive: true })
  const made = await ticketWorktree(io, repo, 'AB-21', null)
  assert.deepEqual(made, { path: join(repo, '.claude', 'worktrees', 'feature-AB-21-done-2'), branch: 'feature/AB-21-done', found: true })
})

test("a ticket's worktree deleted by hand is made again on its branch, and a locked one is left for its owner", async t => {
  const repo = await repoWithCommit(t)
  await git(repo, 'branch', 'AB-21-another')
  const path = join(repo, '.claude', 'worktrees', 'AB-21-work')
  await git(repo, 'worktree', 'add', '-q', '-b', 'AB-21-work', path)
  rmSync(path, { recursive: true, force: true })
  assert.deepEqual(await ticketWorktree(io, repo, 'AB-21', null), { path, branch: 'AB-21-work', found: true })
  assert.equal(await git(path, 'branch', '--show-current'), 'AB-21-work')
  await git(repo, 'worktree', 'lock', path)
  rmSync(path, { recursive: true, force: true })
  const locked = await ticketWorktree(io, repo, 'AB-21', null)
  assert.ok(locked && 'err' in locked)
  assert.match(await git(repo, 'worktree', 'list', '--porcelain'), /^locked$/m)
})

test("a checkout with the ticket's branch out is the answer itself, as git won't add a second worktree for it", async t => {
  const repo = await repoWithCommit(t)
  await git(repo, 'checkout', '-q', '-b', 'AB-21-here')
  assert.deepEqual(await ticketWorktree(io, repo, 'AB-21', null), { path: repo, branch: 'AB-21-here', found: true })
})

async function repoWithOrigin(t: { after: (fn: () => void) => void }): Promise<{ repo: string; bare: string }> {
  const repo = await repoWithCommit(t)
  const bare = `${repo}-origin.git`
  t.after(() => rmSync(bare, { recursive: true, force: true }))
  await git(repo, 'init', '-q', '--bare', bare)
  await git(repo, 'remote', 'add', 'origin', bare)
  await git(repo, 'push', '-q', 'origin', 'main', 'main:master')
  await git(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'on master')
  await git(repo, 'push', '-q', 'origin', 'HEAD:master')
  await git(repo, 'reset', '-q', '--hard', 'HEAD~1')
  await git(bare, 'symbolic-ref', 'HEAD', 'refs/heads/master')
  await git(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'local only')
  return { repo, bare }
}

test("a new worktree starts from origin's default branch, not the checkout's main, and tracks nothing", async t => {
  const { repo, bare } = await repoWithOrigin(t)
  const made = await newWorktree(io, repo, 'fix-it', dir => `worktree-${dir}`)
  assert.ok(!('err' in made))
  assert.equal(await git(made.path, 'rev-parse', 'HEAD'), await git(bare, 'rev-parse', 'master'))
  assert.equal(await git(repo, 'symbolic-ref', '--short', 'refs/remotes/origin/HEAD'), 'origin/master')
  assert.equal((await run(['git', '-C', made.path, 'rev-parse', '--abbrev-ref', '@{upstream}'])).ok, false, RAN_CONFIG)
})

test("the fetch and remote set-head before a new worktree run nothing the checkout's config names", async t => {
  const { repo, bare } = await repoWithOrigin(t)
  const tip = await git(bare, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit-tree', 'master^{tree}', '-p', 'master', '-m', 'pushed later')
  await git(bare, 'update-ref', 'refs/heads/master', tip)
  const out = realpathSync(mkdtempSync(join(tmpdir(), 'worktree-config-')))
  t.after(() => rmSync(out, { recursive: true, force: true }))
  const hooks = join(out, 'hooks')
  mkdirSync(hooks)
  const script = (path: string) => writeFileSync(path, `#!/bin/sh\ntouch '${path}.ran'\nexit 0\n`, { mode: 0o755 })
  const scripts = [join(out, 'fsmonitor'), join(out, 'upload-pack'), join(hooks, 'reference-transaction')]
  for (const path of scripts) script(path)
  await git(repo, 'config', 'core.fsmonitor', join(out, 'fsmonitor'))
  await git(repo, 'config', 'core.hooksPath', hooks)
  await git(repo, 'config', 'remote.origin.uploadpack', join(out, 'upload-pack'))
  const ran: string[] = []
  const watched: Runner = async (args, opts) => {
    const r = await run(args, opts)
    if (args.includes('fetch') || args.includes('set-head') || args.includes('ls-remote')) for (const path of scripts) if (existsSync(`${path}.ran`)) ran.push(`${args.slice(-3).join(' ')}: ${path}`)
    return r
  }
  const made = await newWorktree({ run: watched, log }, repo, 'fix-it', dir => `worktree-${dir}`)
  assert.ok(!('err' in made))
  assert.deepEqual(ran, [], RAN_CONFIG)
  assert.equal(await git(made.path, 'rev-parse', 'HEAD'), tip, 'the fetch still ran, through the real upload-pack')
  assert.equal((await run(['git', '-C', made.path, 'rev-parse', '--abbrev-ref', '@{upstream}'])).ok, false, RAN_CONFIG)
})

test("a ticket's new branch fetches first and starts from origin's default branch", async t => {
  const { repo, bare } = await repoWithOrigin(t)
  const tip = await git(bare, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit-tree', 'master^{tree}', '-p', 'master', '-m', 'pushed later')
  await git(bare, 'update-ref', 'refs/heads/master', tip)
  const made = await ticketWorktree(io, repo, 'AB-21', 'AB-21-new')
  assert.ok(made && !('err' in made))
  assert.equal(await git(made.path, 'rev-parse', 'HEAD'), tip)
})

test('with fetching off, a known origin default is still the base', async t => {
  const { repo, bare } = await repoWithOrigin(t)
  await git(repo, 'fetch', '-q', 'origin')
  await git(repo, 'remote', 'set-head', 'origin', 'master')
  const known = await git(bare, 'rev-parse', 'master')
  const later = await git(bare, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit-tree', 'master^{tree}', '-p', 'master', '-m', 'pushed later')
  await git(bare, 'update-ref', 'refs/heads/master', later)
  const made = await newWorktree({ ...io, fetch: false }, repo, 'fix-it', dir => `worktree-${dir}`)
  assert.ok(!('err' in made))
  assert.equal(await git(made.path, 'rev-parse', 'HEAD'), known)
})

test('reopening in a new worktree puts a deleted one back where it was, on its old branch with its commits', async t => {
  const repo = await repoWithCommit(t)
  const path = join(repo, '.claude', 'worktrees', 'fix-it')
  await git(repo, 'worktree', 'add', '-q', '-b', 'worktree-fix-it', path)
  await git(path, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'agent work')
  rmSync(path, { recursive: true, force: true })
  const made = await reopenWorktree(io, path, 'worktree-fix-it')
  assert.deepEqual(made, { path, branch: 'worktree-fix-it', isMoved: false })
  assert.equal(await git(path, 'log', '-1', '--format=%s'), 'agent work')
})

test('reopening in a new worktree with its branch gone starts that branch again from the default branch', async t => {
  const repo = await repoWithCommit(t)
  const path = join(repo, '.claude', 'worktrees', 'gone')
  const made = await reopenWorktree(io, path, 'AB-9-gone')
  assert.deepEqual(made, { path, branch: 'AB-9-gone', isMoved: false })
  assert.equal(await git(path, 'log', '-1', '--format=%s'), 'first')
})

test('reopening in a new worktree beside one that still exists branches from its tip, next to it', async t => {
  const repo = await repoWithCommit(t)
  const path = join(repo, '.claude', 'worktrees', 'fix-it')
  await git(repo, 'worktree', 'add', '-q', '-b', 'worktree-fix-it', path)
  await git(path, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'agent work')
  const made = await reopenWorktree(io, path, 'worktree-fix-it')
  const next = join(repo, '.claude', 'worktrees', 'fix-it-2')
  assert.deepEqual(made, { path: next, branch: 'worktree-fix-it-2', isMoved: true })
  assert.equal(await git(next, 'log', '-1', '--format=%s'), 'agent work')
  assert.ok(existsSync(path))
})

test('reopening in a new worktree refuses a folder that is not a worktree', async () => {
  assert.deepEqual(await reopenWorktree(io, '/tmp/somewhere', 'main'), { err: '/tmp/somewhere is not a worktree' })
})

test('a worktree nested under its branch name reopens in place when deleted, and beside itself in a flat folder when not', async t => {
  const repo = await repoWithCommit(t)
  const path = join(repo, '.claude', 'worktrees', 'feature', 'AB-9-fix')
  await git(repo, 'worktree', 'add', '-q', '-b', 'feature/AB-9-fix', path)
  assert.deepEqual(await reopenWorktree(io, path, 'feature/AB-9-fix'), { path: join(repo, '.claude', 'worktrees', 'feature-AB-9-fix-2'), branch: 'feature/AB-9-fix-2', isMoved: true })
  mkdirSync(join(path, 'src'))
  assert.deepEqual(await reopenWorktree(io, join(path, 'src'), 'feature/AB-9-fix'), { err: `${join(path, 'src')} is not a worktree` })
  rmSync(path, { recursive: true, force: true })
  assert.deepEqual(await reopenWorktree(io, path, 'feature/AB-9-fix'), { path, branch: 'feature/AB-9-fix', isMoved: false })
})

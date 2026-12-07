import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { run } from '../core/proc.ts'
import { newWorktree, ticketWorktree } from './worktree.ts'

const log = { info: () => {}, error: () => {} }
const io = { run, log }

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
  const made = await ticketWorktree(io, repo, 'TB-21', 'TB-21-let-propose-comment')
  assert.deepEqual(made, { path: join(repo, '.claude', 'worktrees', 'TB-21-let-propose-comment'), branch: 'TB-21-let-propose-comment', found: false })
  assert.equal(await git(join(repo, '.claude', 'worktrees', 'TB-21-let-propose-comment'), 'branch', '--show-current'), 'TB-21-let-propose-comment')
})

test("a ticket's earlier worktree is reused, and its branch is found in any case but not inside a longer key", async t => {
  const repo = await repoWithCommit(t)
  await git(repo, 'worktree', 'add', '-q', '-b', 'TB-210-other', join(repo, '.claude', 'worktrees', 'TB-210-other'))
  const path = join(repo, '.claude', 'worktrees', 'earlier')
  await git(repo, 'worktree', 'add', '-q', '-b', 'tb-21-earlier', path)
  assert.deepEqual(await ticketWorktree(io, repo, 'TB-21', 'TB-21-new'), { path, branch: 'tb-21-earlier', found: true })
})

test("a ticket's branch without a worktree gets one, and a reviewer with nothing to review gets null", async t => {
  const repo = await repoWithCommit(t)
  assert.equal(await ticketWorktree(io, repo, 'TB-21', null), null)
  await git(repo, 'branch', 'TB-21-done')
  const made = await ticketWorktree(io, repo, 'TB-21', null)
  assert.deepEqual(made, { path: join(repo, '.claude', 'worktrees', 'TB-21-done'), branch: 'TB-21-done', found: true })
})

test("a checkout with the ticket's branch out is the answer itself, as git won't add a second worktree for it", async t => {
  const repo = await repoWithCommit(t)
  await git(repo, 'checkout', '-q', '-b', 'TB-21-here')
  assert.deepEqual(await ticketWorktree(io, repo, 'TB-21', null), { path: repo, branch: 'TB-21-here', found: true })
})

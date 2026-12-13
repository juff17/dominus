import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

process.env.AGENT_HUB_LOG_DIR ??= mkdtempSync(join(tmpdir(), 'worktree-kind-'))

const { policyOf, runExec } = await import('./engine.ts')
const { worktree, branchAt } = await import('./worktree.ts')
const { ProposeError } = await import('./types.ts')
type ProposeCx = import('./types.ts').ProposeCx
type Stored = import('./types.ts').Stored

const root = realpathSync(mkdtempSync(join(tmpdir(), 'worktree-kind-repo-')))
after(() => rmSync(root, { recursive: true, force: true }))
const sh = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, stdio: 'pipe' }).toString().trim()

const who = { session: 's-1', pane: '', tmux: '' }
const cx = { exec: runExec, fetch: async () => new Response(), settings: {}, history: () => [], env: {} } as unknown as ProposeCx
const run = { exec: runExec, fetch: cx.fetch, clock: { left: () => 60, inTime: () => {} }, env: {} }

function makeRepo() {
  const repo = join(root, `r${Math.random().toString(36).slice(2)}`)
  mkdirSync(repo)
  sh(repo, 'init', '-q')
  writeFileSync(join(repo, 'a.txt'), 'a\n')
  sh(repo, 'add', 'a.txt')
  sh(repo, 'commit', '-q', '-m', 'first')
  const path = join(repo, '.claude', 'worktrees', 'TB-9-fix')
  sh(repo, 'worktree', 'add', '-q', '-b', 'TB-9-fix', path, 'HEAD')
  return { repo, path }
}

test('a worktree deletion names the worktree, its branch and what would be lost', async () => {
  const p = await worktree.build({ kind: 'worktree', path: '/r/app/.claude/worktrees/TB-9-fix', repo: '/r/app', branch: 'TB-9-fix', lost: ['1 uncommitted change', '2 unpushed commits'] }, who, cx)
  assert.equal(p.kind, 'worktree')
  assert.equal(p.title, 'TB-9-fix · Delete worktree: 1 uncommitted change and 2 unpushed commits')
  assert.equal(p.key, 'worktree:/r/app/.claude/worktrees/TB-9-fix')
  assert.deepEqual(p.tree, { path: '/r/app/.claude/worktrees/TB-9-fix', repo: '/r/app', branch: 'TB-9-fix', lost: ['1 uncommitted change', '2 unpushed commits'] })
  assert.match(String(p.briefing), /holds 1 uncommitted change and 2 unpushed commits\. Delete removes the worktree and its branch TB-9-fix for good\. Reject keeps both\./)
})

test('only a worktree under the repo\'s .claude/worktrees can be proposed', async () => {
  const refused = (field: string) => (e: unknown) => e instanceof ProposeError && e.field === field
  await assert.rejects(worktree.build({ path: '/r/app', repo: '/r/app', branch: 'main' }, who, cx), refused('path'))
  await assert.rejects(worktree.build({ path: '/r/other/.claude/worktrees/x', repo: '/r/app', branch: 'x' }, who, cx), refused('path'))
  await assert.rejects(worktree.build({ path: '/r/app/.claude/worktrees/x/../../..', repo: '/r/app', branch: 'x' }, who, cx), refused('path'))
  await assert.rejects(worktree.build({ path: '/r/app/.claude/worktrees/x', repo: '/r/app', branch: '-D' }, who, cx), refused('branch'))
})

test('Settings ask by default and may delete without asking', () => {
  assert.equal(policyOf('worktree', {}), 'ask')
  assert.equal(policyOf('worktree', { 'approvals.worktree': 'auto' }), 'auto')
  assert.equal(policyOf('worktree', { 'approvals.worktree': 'agent' }), 'ask')
})

test('approving deletes the worktree with its unsaved work, and its branch', async () => {
  const { repo, path } = makeRepo()
  writeFileSync(join(path, 'a.txt'), 'changed\n')
  const p = (await worktree.build({ path, repo, branch: 'TB-9-fix', lost: ['1 uncommitted change'] }, who, cx)) as unknown as Stored
  const r = await worktree.run(p, run)
  assert.match(r.message, /Deleted .*TB-9-fix and its branch TB-9-fix/)
  assert.ok(!existsSync(path))
  assert.equal(sh(repo, 'branch', '--list', 'TB-9-fix'), '')
  assert.ok(existsSync(join(repo, 'a.txt')))
})

test('a worktree that moved to another branch or is gone is left alone', async () => {
  const { repo, path } = makeRepo()
  const p = (await worktree.build({ path, repo, branch: 'TB-9-fix' }, who, cx)) as unknown as Stored
  sh(path, 'checkout', '-q', '-b', 'other')
  await assert.rejects(worktree.run(p, run), /now on other/)
  assert.ok(existsSync(path))
  sh(repo, 'worktree', 'remove', path)
  await assert.rejects(worktree.run(p, run), /no longer a worktree/)
  assert.equal(branchAt(`worktree ${repo}\nbranch refs/heads/main\n\nworktree ${path}\ndetached\n`, path), null)
})

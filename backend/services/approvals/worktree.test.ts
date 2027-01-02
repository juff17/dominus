import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { git } from '../../../tests/fixtures/proposals/fake-forge.ts'

process.env.AGENT_HUB_LOG_DIR ??= mkdtempSync(join(tmpdir(), 'worktree-kind-'))

const { runExec } = await import('./engine.ts')
const { worktreeKind } = await import('./worktree.ts')
const { branchAt } = await import('../../core/repos.ts')
type TreeUsers = import('./worktree.ts').TreeUsers
let users: ReturnType<TreeUsers> = []
const worktree = worktreeKind(() => users)
const { OnlyUserError, ProposeError } = await import('./types.ts')
type ProposeCx = import('./types.ts').ProposeCx
type Stored = import('./types.ts').Stored

const root = realpathSync(mkdtempSync(join(tmpdir(), 'worktree-kind-repo-')))
after(() => rmSync(root, { recursive: true, force: true }))
const sh = git

const who = { session: 's-1', pane: '', tmux: '' }
const cx = { exec: runExec, fetch: async () => new Response(), history: () => [], env: {} } as unknown as ProposeCx
const run = { exec: runExec, fetch: cx.fetch, clock: { left: () => 60, inTime: () => {} }, env: {} }

function makeRepo() {
  const repo = join(root, `r${Math.random().toString(36).slice(2)}`)
  mkdirSync(repo)
  sh(repo, 'init', '-q')
  writeFileSync(join(repo, 'a.txt'), 'a\n')
  sh(repo, 'add', 'a.txt')
  sh(repo, 'commit', '-q', '-m', 'first')
  const path = join(repo, '.claude', 'worktrees', 'AB-9-fix')
  sh(repo, 'worktree', 'add', '-q', '-b', 'AB-9-fix', path, 'HEAD')
  return { repo, path }
}

test('a worktree deletion names the worktree, its branch and what would be lost', async () => {
  const { repo, path } = makeRepo()
  writeFileSync(join(path, 'b.txt'), 'b\n')
  const p = await worktree.build({ kind: 'worktree', path, repo, branch: 'AB-9-fix', app: 'gitlab' }, who, cx)
  assert.equal(p.kind, 'worktree')
  assert.equal(p.title, 'AB-9-fix · Delete worktree: 1 uncommitted change and 1 unpushed commit')
  assert.equal(p.key, `worktree:${path}`)
  const { sign, ...tree } = p.tree as Record<string, unknown>
  assert.deepEqual(tree, { path, repo, branch: 'AB-9-fix', app: 'gitlab', lost: ['1 uncommitted change', '1 unpushed commit'] })
  assert.match(String(sign), /^[0-9a-f]{64}$/)
  assert.match(String(p.briefing), /holds 1 uncommitted change and 1 unpushed commit\. Delete removes the worktree and its branch AB-9-fix for good\. Keep leaves both as they are\./)
})

test('only a worktree under the repo\'s .claude/worktrees can be proposed', async () => {
  const refused = (field: string) => (e: unknown) => e instanceof ProposeError && e.field === field
  await assert.rejects(worktree.build({ path: '/r/app', repo: '/r/app', branch: 'main' }, who, cx), refused('path'))
  await assert.rejects(worktree.build({ path: '/r/other/.claude/worktrees/x', repo: '/r/app', branch: 'x' }, who, cx), refused('path'))
  await assert.rejects(worktree.build({ path: '/r/app/.claude/worktrees/x/../../..', repo: '/r/app', branch: 'x' }, who, cx), refused('path'))
  await assert.rejects(worktree.build({ path: '/r/app/.claude/worktrees/x', repo: '/r/app', branch: '-D' }, who, cx), refused('branch'))
})

test('approving deletes the worktree with its unsaved work, and its branch', async () => {
  const { repo, path } = makeRepo()
  writeFileSync(join(path, 'a.txt'), 'changed\n')
  const p = (await worktree.build({ path, repo, branch: 'AB-9-fix', lost: ['1 uncommitted change'] }, who, cx)) as unknown as Stored
  const r = await worktree.run(p, run)
  assert.match(r.message, /Deleted .*AB-9-fix and its branch AB-9-fix/)
  assert.ok(!existsSync(path))
  assert.equal(sh(repo, 'branch', '--list', 'AB-9-fix'), '')
  assert.ok(existsSync(join(repo, 'a.txt')))
})

test('a worktree that moved to another branch or is gone is left alone', async () => {
  const { repo, path } = makeRepo()
  const p = (await worktree.build({ path, repo, branch: 'AB-9-fix' }, who, cx)) as unknown as Stored
  sh(path, 'checkout', '-q', '-b', 'other')
  await assert.rejects(worktree.run(p, run), /now on other/)
  assert.ok(existsSync(path))
  sh(repo, 'worktree', 'remove', path)
  await assert.rejects(worktree.run(p, run), /no longer a worktree/)
  assert.equal(branchAt(`worktree ${repo}\nbranch refs/heads/main\n\nworktree ${path}\ndetached\n`, path), null)
})

test('a worktree nested under its branch name can be deleted, but not one that holds another worktree', async () => {
  const { repo, path } = makeRepo()
  const nested = join(repo, '.claude', 'worktrees', 'feature', 'AB-10-new')
  sh(repo, 'worktree', 'add', '-q', '-b', 'feature/AB-10-new', nested, 'HEAD')
  await worktree.run((await worktree.build({ path: nested, repo, branch: 'feature/AB-10-new' }, who, cx)) as unknown as Stored, run)
  assert.ok(!existsSync(nested))
  const inner = join(path, 'inner')
  sh(repo, 'worktree', 'add', '-q', '-b', 'AB-11-inner', inner, 'HEAD')
  const p = (await worktree.build({ path, repo, branch: 'AB-9-fix' }, who, cx)) as unknown as Stored
  await assert.rejects(worktree.run(p, run), /another worktree inside it/)
  assert.ok(existsSync(inner))
})

test('a worktree that changed since the question, even back to as many changes, is asked about again and only then deleted', async () => {
  const { path, repo } = makeRepo()
  writeFileSync(join(path, 'a.txt'), 'changed\n')
  const p = (await worktree.build({ path, repo, branch: 'AB-9-fix', app: 'github' }, who, cx)) as unknown as Stored
  writeFileSync(join(path, 'a.txt'), 'more work, still one file\n')
  await assert.rejects(worktree.run(p, run), (e: unknown) => e instanceof OnlyUserError && /changed since you were asked.*1 uncommitted change and 1 unpushed commit/.test(e.message))
  sh(path, 'commit', '-qam', 'the reopened session’s work')
  await assert.rejects(worktree.run(p, run), /It now holds 2 unpushed commits/)
  assert.match(String(p.title), /2 unpushed commits/)
  assert.equal((p.tree as { app?: string }).app, 'github', 'it still follows the same rule')
  assert.ok(existsSync(path))
  await worktree.run(p, run)
  assert.ok(!existsSync(path))
})

test('a question asked before Dominus recorded what the worktree held is asked again', async () => {
  const { path, repo } = makeRepo()
  const p = (await worktree.build({ path, repo, branch: 'AB-9-fix' }, who, cx)) as unknown as Stored
  const { sign: _, ...old } = p.tree as Record<string, unknown>
  p.tree = old
  await assert.rejects(worktree.run(p, run), OnlyUserError)
  assert.ok(existsSync(path))
})

test('a worktree is left alone while a session is in it, running or stopped, and while the sessions aren’t known', async t => {
  t.after(() => {
    users = []
  })
  const { path, repo } = makeRepo()
  users = [{ id: 's-1', pid: 41, title: 'Fix the sync' }]
  const p = { ...(await worktree.build({ path, repo, branch: 'AB-9-fix' }, who, cx)), session: 's-1', at: Date.now() } as unknown as Stored
  for (const [found, why] of [
    [[{ id: 's-1', pid: 42, title: 'Reopened' }], /Reopened works in/],
    [[{ id: 's-1', pid: 0, title: 'Reopened, then stopped' }], /stopped works in/],
    [[{ id: 's-2', pid: 41, title: 'Another' }], /Another works in/],
    [null, /doesn’t know yet/],
  ] as const) {
    users = found
    await assert.rejects(worktree.run(p, run), why)
  }
  users = [{ id: 's-1', pid: 41, title: 'Fix the sync' }]
  await assert.rejects(worktree.run({ ...p, at: Date.now() - 60_000 }, run), /Fix the sync works in/)
  await assert.rejects(worktree.run({ ...p, at: Date.now() + 3_600_000 }, run), /Fix the sync works in/, 'asked before the clock was set back')
  assert.ok(existsSync(path))
  await worktree.run(p, run)
  assert.ok(!existsSync(path), 'the session that just closed doesn’t count while it leaves the list')
})

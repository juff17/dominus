// fetch-before-worktree.sh, the PreToolUse(EnterWorktree, Bash) hook: when
// it fetches the remote, and that it never blocks the tool call. A local repo
// is cloned from an upstream that gains a commit after the clone.

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'

const HOOK = join(import.meta.dirname, '..', 'hooks', 'fetch-before-worktree.sh')

function world(t: TestContext) {
  const tmp = mkdtempSync(join(tmpdir(), 'fetch-hook-'))
  t.after(() => rmSync(tmp, { recursive: true, force: true }))
  const settings = join(tmp, 'settings.json')
  const env: Record<string, string> = { ...(Object.fromEntries(Object.entries(process.env).filter(([k, v]) => !k.startsWith('GIT_') && v !== undefined)) as Record<string, string>), HOME: tmp, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', AGENT_HUB_SETTINGS: settings }
  const git = (cwd: string, ...args: string[]): string => {
    const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'init.defaultBranch=main', ...args], { cwd, env, encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
    return r.stdout.trim()
  }
  const up = join(tmp, 'up')
  mkdirSync(up)
  git(up, 'init', '-q')
  git(up, 'commit', '-q', '--allow-empty', '-m', 'one')
  const repo = join(tmp, 'repo')
  git(tmp, 'clone', '-q', up, repo)
  git(up, 'commit', '-q', '--allow-empty', '-m', 'two')
  const hook = (tool: string, toolInput: Record<string, unknown>, cwd = repo): string => {
    const r = spawnSync(HOOK, [], { input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: tool, tool_input: toolInput, cwd }), env, encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
    return r.stdout
  }
  const fetched = () => git(repo, 'rev-parse', 'origin/main') === git(up, 'rev-parse', 'main')
  return { tmp, settings, repo, git, hook, fetched }
}

test('EnterWorktree with a new name fetches', t => {
  const w = world(t)
  assert.equal(w.fetched(), false)
  w.hook('EnterWorktree', { name: 'fix-x' })
  assert.equal(w.fetched(), true)
})

test('git worktree add in Bash fetches; other git commands do not', t => {
  const w = world(t)
  w.hook('Bash', { command: 'git worktree list' })
  assert.equal(w.fetched(), false)
  w.hook('Bash', { command: 'git worktree add -b x ../wt origin/main' })
  assert.equal(w.fetched(), true)
})

test('entering an existing worktree does not fetch', t => {
  const w = world(t)
  w.hook('EnterWorktree', { path: w.repo })
  assert.equal(w.fetched(), false)
})

test('the setting turns it off, and a broken settings file reads as on', t => {
  const w = world(t)
  writeFileSync(w.settings, JSON.stringify({ 'worktree.fetch': false }))
  w.hook('EnterWorktree', { name: 'fix-x' })
  assert.equal(w.fetched(), false)
  writeFileSync(w.settings, '{not json')
  w.hook('EnterWorktree', { name: 'fix-x' })
  assert.equal(w.fetched(), true)
})

test('a fetch that fails warns without blocking, and outside git it does nothing', t => {
  const w = world(t)
  w.git(w.repo, 'remote', 'set-url', 'origin', join(w.tmp, 'gone'))
  const out = JSON.parse(w.hook('EnterWorktree', { name: 'fix-x' }))
  assert.match(out.systemMessage, /git fetch origin failed/)
  assert.equal('decision' in out, false)
  assert.equal(w.hook('EnterWorktree', { name: 'fix-x' }, w.tmp), '')
})

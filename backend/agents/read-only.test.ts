// The read-only agent's rules: they only ever tighten what they're laid on.
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { withReadOnly } from './read-only.ts'
import { sandboxRules } from './sandbox.ts'
import { sharedSettings, withSandbox } from './shared-settings.ts'

type Out = {
  permissions: { allow: string[]; deny: string[]; ask?: string[] }
  sandbox: { enabled: boolean; allowUnsandboxedCommands: boolean; excludedCommands: string[]; filesystem: { denyWrite: string[]; denyRead: string[] } }
  env: Record<string, string>
}

const ro = (closed = ['/c/site']) => withReadOnly(withSandbox(sharedSettings('/hub'), sandboxRules(false)), closed) as unknown as Out

test('no file tool, commit or push, whatever the shared settings allow', () => {
  const s = ro()
  for (const rule of ['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Bash(git commit*)', 'Bash(git push*)', 'Bash(git checkout*)', 'Bash(gh pr checkout*)', 'Bash(glab mr note*)', 'Bash(gh api *-X*)', 'mcp__github__*'])
    assert.ok(s.permissions.deny.includes(rule), rule)
  assert.deepEqual(
    s.permissions.allow.filter(r => /^(Edit|Write)|git (commit|push)|pr create|mr create/.test(r)),
    [],
    'no allow left that a deny would have to beat',
  )
  assert.ok(s.permissions.allow.includes('Bash(gh pr diff *)'), 'reads stay allowed')
})

test('the repo is closed to writes, and push, pull and docker run inside the sandbox', () => {
  const s = ro(['/c/site', '/c/site/.claude/worktrees/review-pr-12'])
  assert.equal(s.sandbox.enabled, true)
  assert.equal(s.sandbox.allowUnsandboxedCommands, false)
  assert.ok(s.sandbox.filesystem.denyWrite.includes('/c/site'))
  assert.ok(s.sandbox.filesystem.denyWrite.includes('/c/site/.claude/worktrees/review-pr-12'))
  for (const c of ['git push *', 'git pull *', 'docker *']) assert.ok(!s.sandbox.excludedCommands.includes(c), c)
  assert.ok(s.sandbox.excludedCommands.includes('gh *'), 'gh still reads with your login')
  assert.equal(s.env.DOMINUS_READ_ONLY, '1')
})

test('the sandbox’s own denies all stay', () => {
  const base = withSandbox(sharedSettings('/hub'), sandboxRules(false)) as unknown as Out
  const s = ro()
  for (const r of base.permissions.deny) assert.ok(s.permissions.deny.includes(r), r)
  for (const p of base.sandbox.filesystem.denyWrite) assert.ok(s.sandbox.filesystem.denyWrite.includes(p), p)
  assert.deepEqual(s.sandbox.filesystem.denyRead, base.sandbox.filesystem.denyRead)
})

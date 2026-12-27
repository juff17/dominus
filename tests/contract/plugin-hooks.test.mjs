import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, symlinkSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'

import { REPO, sandbox } from '../harness.mjs'

const PLUGIN = join(REPO, 'plugins', 'dominus')
const { hooks } = JSON.parse(readFileSync(join(PLUGIN, 'hooks', 'hooks.json'), 'utf8'))

function installed(t, { isInstalled = true } = {}) {
  const box = sandbox('plugin-hooks')
  t.after(() => box.cleanup())
  const share = join(box.home, '.local', 'share', 'dominus')
  mkdirSync(share, { recursive: true })
  if (isInstalled) {
    symlinkSync(REPO, join(share, 'current'))
    symlinkSync('current/backend', join(share, 'backend'))
  }
  const env = { ...box.env, PATH: `${dirname(process.execPath)}:${box.env.PATH}`, CLAUDE_PLUGIN_ROOT: PLUGIN, AGENT_HUB_LOG_DIR: join(box.root, 'logs') }
  const run = (tool_name, tool_input) =>
    hooks.PreToolUse.filter(h => new RegExp(`^(?:${h.matcher})$`).test(tool_name))
      .flatMap(h => h.hooks)
      .map(h => spawnSync('sh', ['-c', h.command], { env, cwd: box.home, encoding: 'utf8', timeout: 30_000, input: JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 's1', cwd: box.home, tool_name, tool_input }) }))
  return { box, run }
}

const isDenied = r => r.status === 2 || (r.status === 0 && r.stdout.trim() !== '' && JSON.parse(r.stdout).hookSpecificOutput?.permissionDecision === 'deny')

test('the hook commands Claude Code runs refuse a read of a token file, and let an ordinary call through', t => {
  const { box, run } = installed(t)
  const refused = run('Read', { file_path: box.write(join(box.runtime, 'agent-hub', 'api.token'), 'not-real') })
  assert.ok(refused.some(isDenied), 'reading dominusd’s token must be refused')
  const allowed = run('Bash', { command: 'ls' })
  assert.ok(allowed.length > 1)
  for (const r of allowed) assert.equal(isDenied(r) || r.status !== 0, false, r.stderr)
  assert.ok(run('Bash', { command: 'curl --unix-socket "$XDG_RUNTIME_DIR/agent-hub/api.sock" http://localhost/v1/proposals' }).some(isDenied), 'a call to dominusd’s API must be refused')
})

test('without an installed Dominus the guard refuses the call, and the ticket guard and session start do not block', t => {
  const { run } = installed(t, { isInstalled: false })
  const guard = run('Read', { file_path: '/tmp/a' })
  assert.ok(guard.length > 0 && guard.every(isDenied))
  const ticket = run('mcp__atlassian__editJiraIssue', {})
  assert.ok(ticket.length > 0)
  for (const r of ticket) assert.equal(r.status, 0, r.stderr)
})

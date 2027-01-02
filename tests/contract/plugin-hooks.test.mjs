import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, readFileSync, readdirSync, symlinkSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'

import { REPO, sandbox } from '../harness.mjs'

const PLUGIN = join(REPO, 'plugins', 'dominus')
const { hooks } = JSON.parse(readFileSync(join(PLUGIN, 'hooks', 'hooks.json'), 'utf8'))

function installed(t, { isInstalled = true, more = {} } = {}) {
  const box = sandbox('plugin-hooks')
  t.after(() => box.cleanup())
  const share = join(box.home, '.local', 'share', 'dominus')
  mkdirSync(share, { recursive: true })
  if (isInstalled) {
    symlinkSync(REPO, join(share, 'current'))
    symlinkSync('current/backend', join(share, 'backend'))
  }
  const env = { ...box.env, PATH: `${dirname(process.execPath)}:${box.env.PATH}`, CLAUDE_PLUGIN_ROOT: PLUGIN, AGENT_HUB_LOG_DIR: join(box.root, 'logs'), ...more }
  const run = (tool_name, tool_input) =>
    hooks.PreToolUse.filter(h => new RegExp(`^(?:${h.matcher})$`).test(tool_name))
      .flatMap(h => h.hooks)
      .map(h => spawnSync('sh', ['-c', h.command], { env, cwd: box.home, encoding: 'utf8', timeout: 30_000, input: JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 's1', cwd: box.home, tool_name, tool_input }) }))
  const start = () => hooks.SessionStart.flatMap(h => h.hooks).map(h => spawnSync('sh', ['-c', h.command], { env, cwd: box.home, encoding: 'utf8', timeout: 30_000, input: '{}' }))
  return { box, run, start }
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

test('a ticket session may not write to its ticket through any tool that can', t => {
  const { run } = installed(t, { more: { DOMINUS_TICKET_ROLE: 'review' } })
  const writes = { transitionJiraIssue: {}, editJiraIssue: {}, addCommentToJiraIssue: {}, addOrEditJiraIssueComment: {}, executeWrite: { name: 'editJiraIssue', inputs: {} }, executeDestructive: { name: 'transitionJiraIssue', inputs: {} } }
  for (const [tool, input] of Object.entries(writes)) assert.ok(run(`mcp__plugin_atlassian_atlassian__${tool}`, { issueIdOrKey: 'ENG-1', ...input }).some(isDenied), `${tool} must be refused`)
})

test('without an installed Dominus the guard refuses the call, and neither the ticket guard nor a session start blocks', t => {
  const { run, start } = installed(t, { isInstalled: false })
  const guard = run('Read', { file_path: '/tmp/a' })
  assert.ok(guard.length > 0 && guard.every(isDenied))
  const ticket = run('mcp__atlassian__editJiraIssue', {})
  assert.ok(ticket.length > 0)
  for (const r of ticket) assert.equal(r.status, 0, r.stderr)
  const starts = [...start(), ...installed(t).start()]
  assert.equal(starts.length, 2)
  for (const r of starts) assert.notEqual(r.status, 2, 'exit 2 from a hook blocks Claude Code')
  assert.equal(starts[1].status, 0, starts[1].stderr)
})

test('a hook that crashes exits 2, the only exit code that makes Claude Code refuse the call', t => {
  const box = sandbox('hook-crash')
  t.after(() => box.cleanup())
  const env = { ...box.env, PATH: `${dirname(process.execPath)}:${box.env.PATH}`, AGENT_HUB_LOG_DIR: join(box.root, 'logs') }
  const r = spawnSync(join(REPO, 'backend', 'bin', 'dominus-hook'), [box.write('boom.ts', 'process.exit(1)\n')], { env, encoding: 'utf8', timeout: 30_000 })
  assert.equal(r.status, 2, r.stderr)
})

test('a hook keeps its converted code for the next call, and still refuses with it', t => {
  const { box, run } = installed(t)
  const token = box.write(join(box.runtime, 'agent-hub', 'api.token'), 'not-real')
  for (let i = 0; i < 2; i++) {
    assert.ok(run('Read', { file_path: token }).some(isDenied))
    const kept = readdirSync(join(box.cache, 'dominus', 'node'), { recursive: true, withFileTypes: true }).filter(f => f.isFile())
    assert.ok(kept.length > 5, `${kept.length} files kept`)
  }
})

test('a session start prints nothing and saves the claude link itself', t => {
  const box = sandbox('claude-start')
  t.after(() => box.cleanup())
  const real = box.write('versions/1.0.0', '#!/bin/sh\n')
  chmodSync(real, 0o755)
  const bin = join(box.root, 'link-bin')
  mkdirSync(bin)
  symlinkSync(real, join(bin, 'claude'))
  const env = { ...box.env, PATH: `${bin}:${dirname(process.execPath)}:${box.env.PATH}`, TMUX: `/tmp/tmux-1/${box.env.AGENT_HUB_TABS_SOCKET},1,0`, AGENT_HUB_LOG_DIR: join(box.root, 'logs') }
  const r = spawnSync(join(REPO, 'backend', 'bin', 'dominus-claude-start'), [], { env, encoding: 'utf8', timeout: 30_000 })
  assert.deepEqual([r.status, r.stdout], [0, ''], 'Claude Code adds what a SessionStart hook prints to the session’s context')
  assert.equal(readFileSync(join(box.cache, 'ghostty-layout', 'claude'), 'utf8').trim(), join(bin, 'claude'), 'Save the link, not the versioned file it points at: an update removes that file')
})

test('the Antigravity session hook answers with JSON and exit 0 whatever it reads, and never with a decision', t => {
  const box = sandbox('session-hook')
  t.after(() => box.cleanup())
  const env = { ...box.env, PATH: `${dirname(process.execPath)}:${box.env.PATH}`, AGENT_HUB_LOG_DIR: join(box.root, 'logs'), DOMINUS_RULES_FILE: box.write('rules.txt', 'be brief') }
  const ask = input => {
    const r = spawnSync(join(REPO, 'backend', 'bin', 'dominus-session-hook'), ['antigravity'], { env, input, encoding: 'utf8', timeout: 30_000 })
    assert.equal(r.status, 0, r.stderr)
    return JSON.parse(r.stdout)
  }
  assert.deepEqual(ask('not json'), {})
  assert.deepEqual(ask(JSON.stringify({ hookEventName: 'Stop' })), {})
  assert.deepEqual(ask(JSON.stringify({ hookEventName: 'SessionStart' })), { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: 'be brief' } })
})

test('the turn hook lets a command go at once, whoever asks, while nothing heavy runs or the agent is outside the limited group', t => {
  const box = sandbox('turn-hook')
  t.after(() => box.cleanup())
  const env = { ...box.env, PATH: `${dirname(process.execPath)}:${box.env.PATH}`, AGENT_HUB_LOG_DIR: join(box.root, 'logs') }
  const ask = (...args) => {
    const r = spawnSync(join(REPO, 'backend', 'bin', 'dominus-turn'), args, { env, input: JSON.stringify({ tool_input: { command: 'make' }, cwd: '/' }), encoding: 'utf8', timeout: 30_000 })
    assert.equal(r.status, 0, r.stderr)
    return JSON.parse(r.stdout)
  }
  assert.deepEqual(ask('claude', '300'), {})
  box.write(join(box.runtime, 'agent-hub', 'heavy-running'), '')
  assert.deepEqual(ask('antigravity', '30'), {})
})

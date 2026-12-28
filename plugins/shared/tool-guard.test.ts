import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'
import { fileURLToPath } from 'node:url'

type Box = { root: string; home: string; env: Record<string, string>; write(path: string, content: unknown): string; cleanup(): void }
const { sandbox }: { sandbox(name: string): Box } = await import(new URL('../../tests/harness.mjs', import.meta.url).href)

const REPO = fileURLToPath(new URL('../..', import.meta.url))
const ID = '7b6801c5-720d-4bdb-8781-750c2dc577da'
type Hook = { matcher: string; hooks: { command: string }[] }
const HOOKS: Hook[] = JSON.parse(readFileSync(join(REPO, 'plugins', 'antigravity', 'hooks.json'), 'utf8'))['dominus-guard'].PreToolUse

function guard(t: TestContext, { isInstalled = true, env = {} }: { isInstalled?: boolean; env?: Record<string, string> } = {}) {
  const box = sandbox('tool-guard')
  t.after(() => box.cleanup())
  const share = join(box.home, '.local', 'share', 'dominus')
  mkdirSync(share, { recursive: true })
  if (isInstalled) {
    symlinkSync(REPO, join(share, 'current'))
    symlinkSync('current/backend', join(share, 'backend'))
  }
  const cwd = join(box.root, 'work')
  mkdirSync(cwd)
  const ask = (name: string, args: Record<string, unknown>, extra: Record<string, unknown> = {}): { decision?: string; reason?: string } => {
    const hook = HOOKS.find(h => new RegExp(`^(?:${h.matcher})$`).test(name))
    assert.ok(hook, `no guard for ${name}`)
    const input = JSON.stringify({ hookEventName: 'PreToolUse', conversationId: ID, rootConversationId: ID, cwd, toolCall: { id: 'c', name, args }, ...extra })
    const r = spawnSync('sh', ['-c', hook.hooks[0].command], { cwd, env: { ...box.env, AGENT_HUB_LOG_DIR: join(box.root, 'logs'), DOMINUS_ANTIGRAVITY_DIR: join(box.root, 'agy'), ...env }, input, encoding: 'utf8', timeout: 30_000 })
    assert.equal(r.status, 0, r.stderr)
    return JSON.parse(r.stdout)
  }
  return { box, cwd, ask, run: box.env.XDG_RUNTIME_DIR, state: box.env.XDG_STATE_HOME }
}

test('an Antigravity tool is held to the same rules as Claude Code’s', t => {
  const { ask, run, state } = guard(t)
  const denied = (name: string, args: Record<string, unknown>) => assert.equal(ask(name, args).decision, 'deny', `${name} ${JSON.stringify(args)}`)
  denied('run_command', { CommandLine: `cat ${run}/agent-hub/api.tok?n` })
  denied('read_file', { Path: `${run}/agent-hub/mcp.token` })
  denied('read_file', { Path: '../runtime/agent-hub/api.token' })
  denied('edit_file', { Path: `${state}/agent-hub/settings.json`, Target: 'a', Replacement: 'b' })
  denied('manage_task', { Action: 'send_input', TaskId: '1', Input: `cat ${run}/agent-hub/api.token\n` })
  assert.deepEqual(ask('run_command', { CommandLine: 'echo hi' }), {})
  assert.deepEqual(ask('read_file', { Path: `${state}/agent-hub/settings.json` }), {})
  assert.deepEqual(ask('manage_task', { Action: 'list' }), {})
})

test('a call the guard can’t read or run is refused, and an MCP call goes on', t => {
  assert.equal(guard(t).ask('run_command', {}, { toolCall: null }).decision, 'deny')
  const gone = guard(t, { isInstalled: false })
  const refused = gone.ask('run_command', { CommandLine: 'echo hi' })
  assert.equal(refused.decision, 'deny', 'Antigravity runs the tool when a hook fails, so hooks.json must print the refusal itself')
  assert.match(refused.reason ?? '', /reinstall Dominus/)
  assert.deepEqual(gone.ask('call_mcp_tool', { ServerName: 'x', ToolName: 'y', Arguments: {} }), {})
})

const comment = { ServerName: 'atlassian', ToolName: 'addCommentToJiraIssue', Arguments: { issueIdOrKey: 'ENG-1', body: 'hi' } }

test('a ticket session never writes to the ticket, known by its role or by its first prompt', t => {
  assert.match(guard(t, { env: { DOMINUS_TICKET_ROLE: 'work' } }).ask('call_mcp_tool', comment).reason ?? '', /propose_jira/)
  const { ask, box } = guard(t)
  assert.deepEqual(ask('call_mcp_tool', comment), {})
  const said = { step_index: 0, type: 'USER_INPUT', content: '<USER_REQUEST>\n/dominus:check ENG-1\n</USER_REQUEST>' }
  box.write(join(box.root, 'agy', 'brain', ID, '.system_generated', 'logs', 'transcript_full.jsonl'), `${JSON.stringify(said)}\n`)
  assert.equal(ask('call_mcp_tool', comment).decision, 'deny')
  assert.equal(ask('call_mcp_tool', comment, { conversationId: 'a-subagent' }).decision, 'deny', 'its subagents too')
})

test('the remote is fetched before a worktree is added', t => {
  const { ask, box, cwd } = guard(t)
  const git = (at: string, ...args: string[]) => assert.equal(spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: at, env: box.env, encoding: 'utf8' }).status, 0, args.join(' '))
  const origin = join(box.root, 'origin')
  mkdirSync(origin)
  git(origin, 'init', '-q', '-b', 'main')
  git(origin, 'commit', '-q', '--allow-empty', '-m', 'one')
  git(cwd, 'init', '-q')
  git(cwd, 'remote', 'add', 'origin', origin)
  const fetched = () => existsSync(join(cwd, '.git', 'FETCH_HEAD'))
  assert.deepEqual(ask('run_command', { CommandLine: 'git status' }), {})
  assert.equal(fetched(), false)
  assert.deepEqual(ask('run_command', { CommandLine: 'git worktree add ../x' }), {})
  assert.equal(fetched(), true)
})

test('commands that touch the hidden dominus-jobs tmux server are denied', t => {
  const { ask } = guard(t)
  const r = ask('run_command', { CommandLine: 'tmux -L dominus-jobs send-keys -t =abc Enter' })
  assert.equal(r.decision, 'deny')
  assert.match(r.reason ?? '', /dominus-jobs|jobs tmux/i)
})

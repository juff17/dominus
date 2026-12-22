import assert from 'node:assert/strict'
import { test } from 'node:test'
import { describeTool } from '../classify.ts'
import { readLines } from '../tail.ts'
import { Turn, emptyTranscript } from '../transcript.ts'
import { antigravity, antigravityLaunchArgs, antigravityModel, antigravityRefusal, showsAntigravityPermission } from './antigravity.ts'

const line = (step: number, o: Record<string, unknown>) => JSON.stringify({ step_index: step, source: 'MODEL', status: 'DONE', created_at: `2026-12-21T10:00:${String(step).padStart(2, '0')}Z`, ...o })
const asked = (step: number, text: string) => line(step, { source: 'USER_EXPLICIT', type: 'USER_INPUT', content: `<USER_REQUEST>\n${text}\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nlocal time\n</ADDITIONAL_METADATA>` })
const said = (step: number, o: Record<string, unknown>) => line(step, { type: 'PLANNER_RESPONSE', model: 'gemini-4-carbon-low', input_tokens: 2000, cache_read_tokens: 10_000, ...o })
const call = (name: string, args: Record<string, unknown>) => ({ name, args })
const result = (step: number, o: Record<string, unknown> = {}) => line(step, { type: 'GENERIC', content: 'ok', ...o })

function read(...lines: string[]) {
  const t = emptyTranscript()
  readLines(t, lines.join('\n'), '', 'antigravity')
  return t
}

test('a turn reads as the prompt alone, the reply, the model and the tokens in use', () => {
  const t = read(asked(0, 'Fix the build'), said(1, { content: 'Fixed.' }))
  assert.equal(t.prompt?.text, 'Fix the build')
  assert.equal(t.reply?.text, 'Fixed.')
  assert.equal(t.model, 'gemini-4-carbon-low')
  assert.equal(t.ctx, 12_000)
  assert.equal(t.turn.is, Turn.Closed)
  assert.equal(t.turnEndAt, Date.parse('2026-12-21T10:00:01Z'))
})

test('parallel tool calls are answered by the steps after them, so only the unanswered one still runs', () => {
  const t = read(asked(0, 'Go'), said(1, { tool_calls: [call('read_file', { Path: '/p/a.ts' }), call('run_command', { CommandLine: 'npm test' })] }), result(2))
  assert.deepEqual(t.tools.map(c => describeTool(c, '/p')), ['Bash(npm test)'])
  assert.equal(t.turn.is, Turn.Open)
  readLines(t, result(3, { status: 'ERROR', error: 'exit 1' }), '', 'antigravity')
  assert.deepEqual(t.tools, [])
})

test('a canceled step ends the turn', () => {
  const t = read(asked(0, 'Go'), said(1, { tool_calls: [call('run_command', { CommandLine: 'sleep 60' })] }), result(2, { status: 'CANCELED' }))
  assert.equal(t.turn.is, Turn.Closed)
  assert.deepEqual(t.tools, [])
})

test('notes the system adds change nothing', () => {
  const t = read(asked(0, 'Go'), said(1, { content: 'Done.' }), line(2, { source: 'SYSTEM', type: 'SYSTEM_MESSAGE', content: 'a task ended' }))
  assert.equal(t.prompt?.text, 'Go')
  assert.equal(t.turn.is, Turn.Closed)
})

test('its tools show under the names the rest of Dominus knows, and unknown ones under their own', () => {
  const shown = (name: string, args: Record<string, unknown>) => describeTool(read(said(1, { tool_calls: [call(name, args)] })).tools[0] ?? null, '/p')
  assert.equal(shown('edit_file', { Path: '/p/src/a.ts' }), 'Edit(src/a.ts)')
  assert.equal(shown('call_mcp_tool', { ServerName: 'dominus', ToolName: 'list_prs', Arguments: {} }), 'list_prs (MCP)')
  assert.equal(shown('search_web', { query: 'tmux hooks' }), 'WebSearch(tmux hooks)')
  assert.equal(shown('manage_task', { Action: 'list' }), 'manage_task')
})

const event = (hookEventName: string, o: Record<string, unknown> = {}) => ({ hookEventName, conversationId: 'c-1', rootConversationId: 'c-1', workspacePaths: ['/p/app'], cwd: '/p/app/src', ...o })

test('each hook says whether the session works, waits for an answer or rests', () => {
  const status = (name: string, o?: Record<string, unknown>) => antigravity.sessionOf(event(name, o))?.status
  assert.equal(status('SessionStart'), 'idle')
  assert.equal(status('SessionStart', { lastUserInput: 'Go' }), 'busy')
  assert.equal(status('PreInvocation'), 'busy')
  assert.equal(status('PreToolUse', { toolCall: { name: 'ask_question' } }), 'waiting')
  assert.equal(status('PostToolUse', { toolCall: { name: 'ask_question' } }), 'busy')
  assert.equal(status('Stop'), 'idle')
  assert.equal(antigravity.sessionOf(event('Stop'))?.cwd, '/p/app')
})

test('a subagent’s hooks never change its parent’s session, and an id that could be a path is refused', () => {
  assert.equal(antigravity.sessionOf(event('Stop', { conversationId: 'child' })), null)
  assert.equal(antigravity.sessionOf(event('Stop', { conversationId: '../../x', rootConversationId: '../../x' })), null)
})

test('one-shot and editor runs are headless, a prompt that mentions -p is not', () => {
  assert.equal(antigravity.isHeadless(['agy', '-p', 'hi']), true)
  assert.equal(antigravity.isHeadless(['agy', '--print=hi']), true)
  assert.equal(antigravity.isHeadless(['agy', 'acp']), true)
  assert.equal(antigravity.isHeadless(['agy', '-i', 'explain the -p flag']), false)
})

test('antigravityLaunchArgs maps model, effort, mode, resume and initial prompt', () => {
  assert.deepEqual(antigravityLaunchArgs({ model: 'gemini-4-neon', effort: 'high', mode: 'acceptEdits', prompt: 'fix tests' }), ['--model', 'gemini-4-neon', '--effort', 'high', '--mode', 'accept-edits', '-i', 'fix tests'])
  assert.deepEqual(antigravityLaunchArgs({ model: 'opus', effort: 'high', mode: 'auto', prompt: 'go' }), ['--model', 'gemini-4-carbon-high', '--mode', 'auto', '-i', 'go'])
  assert.deepEqual(antigravityLaunchArgs({ mode: 'auto', resume: 'conv-1', prompt: 'ignored' }), ['--mode', 'auto', '--conversation', 'conv-1'])
  assert.deepEqual(antigravityLaunchArgs({ model: 'default', effort: 'default', mode: 'unknown' }), [])
})

test('antigravityModel maps Claude family IDs to agy model IDs and caps Carbon at high', () => {
  assert.deepEqual(antigravityModel('fable', 'max'), { value: 'gemini-4-neon-xhigh', hasEffort: true })
  assert.deepEqual(antigravityModel('opus', 'xhigh'), { value: 'gemini-4-carbon-high', hasEffort: true })
  assert.deepEqual(antigravityModel('sonnet', 'medium'), { value: 'gemini-4-hydrogen-medium', hasEffort: true })
  assert.deepEqual(antigravityModel('haiku', 'low'), { value: 'gemini-helium-low', hasEffort: true })
  assert.equal(antigravityModel('default', 'high'), null)
  assert.deepEqual(antigravityModel('gemini-4-neon-high', 'low'), { value: 'gemini-4-neon-high', hasEffort: false })
})

test('antigravityRefusal refuses sandboxed and read-only starts until the shared sandbox lands', () => {
  assert.equal(antigravityRefusal({}), null)
  assert.match(antigravityRefusal({ sandbox: true }) ?? '', /sandboxed/i)
  assert.match(antigravityRefusal({ readOnly: ['/repo'] }) ?? '', /read-only/i)
})

test('showsAntigravityPermission detects an on-screen Allow/Deny prompt only in the bottom lines', () => {
  assert.equal(showsAntigravityPermission('Running command...\n❯ 1. Allow\n  2. Deny'), true)
  assert.equal(showsAntigravityPermission('All done.\nNo prompts here.'), false)
  assert.equal(showsAntigravityPermission(`❯ Allow\nDeny\n${'\n'.repeat(20)}idle`), false)
})

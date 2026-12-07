// hooks/ticket-guard.ts, the PreToolUse hook on the tracker's write tools: in
// a session the hub started for a ticket it allows one move and edits that
// set only the assignee, and it never blocks a call on its own error. The
// cases are test_ticket_guard.py's, run against the hook as Claude Code runs
// it: a process with the event on stdin.

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { appendFileSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'
import { fileURLToPath } from 'node:url'

type Box = { root: string; env: Record<string, string>; cleanup(): void }
const { sandbox }: { sandbox(name: string): Box } = await import(new URL('../../../tests/harness.mjs', import.meta.url).href)

type Input = Record<string, unknown>
type Out = { hookSpecificOutput: { hookEventName: string; permissionDecision: string; permissionDecisionReason: string } } | null

const PLUGIN = fileURLToPath(new URL('..', import.meta.url))
const HOOK = join(PLUGIN, 'hooks', 'ticket-guard.ts')
const HANDOFF = `From the hub: Ask through AskUserQuestion.
Ticket: ENG-412 (jira)
Link: https://acme.atlassian.net/browse/ENG-412
Site: https://acme.atlassian.net
Assign to: account 5b10ac8d82e05b22cc7d4ef5 (Jane Doe)
Unassigned: yes
Started column: In Progress (status ids 3, 10001)
Board: Payments, Sprint 42
Folder: ~/projects
My prompt:
/dominus:ticket-work https://acme.atlassian.net/browse/ENG-412`
const MOVE = { cloudId: 'https://acme.atlassian.net', issueIdOrKey: 'ENG-412', transition: { id: '21' } }
const ASSIGN = { accountId: '5b10ac8d82e05b22cc7d4ef5' }
const COMMENT = { cloudId: 'https://acme.atlassian.net', issueIdOrKey: 'ENG-412', commentBody: 'Tested on abc1234: all pass.' }

type Guard = {
  root: string
  logs: string
  start(prompt: string): void
  result(toolUseId: string, error: boolean): void
  runHook(stdin: string): Out
  hook(tool: string, toolInput: Input, session?: string, toolUseId?: string): Out
  transcript: string
}

function guard(t: TestContext): Guard {
  const box = sandbox('ticket-guard')
  t.after(() => box.cleanup())
  const logs = join(box.root, 'logs')
  const env: Record<string, string> = { ...box.env, XDG_RUNTIME_DIR: join(box.root, 'run'), AGENT_HUB_LOG_DIR: logs }
  delete env.CLAUDE_CODE_SESSION_ID
  const transcript = join(box.root, 'session.jsonl')
  const g: Guard = {
    root: box.root,
    logs,
    transcript,
    // A transcript as Claude writes it: a meta caveat, then the first prompt.
    start(prompt) {
      const entries = [
        { type: 'user', isMeta: true, message: { role: 'user', content: 'Caveat: local commands' } },
        { type: 'user', message: { role: 'user', content: prompt } },
      ]
      writeFileSync(transcript, entries.map(e => `${JSON.stringify(e)}\n`).join(''))
    },
    result(toolUseId, error) {
      const entry = { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUseId, is_error: error, content: 'done' }] } }
      appendFileSync(transcript, `${JSON.stringify(entry)}\n`)
    },
    runHook(stdin) {
      const r = spawnSync(process.execPath, [HOOK], { input: stdin, env, encoding: 'utf8', timeout: 30_000 })
      assert.equal(r.status, 0, r.stderr)
      return r.stdout.trim() ? JSON.parse(r.stdout) : null
    },
    hook(tool, toolInput, session = 's1', toolUseId = 'toolu_1') {
      return g.runHook(
        JSON.stringify({ hook_event_name: 'PreToolUse', session_id: session, transcript_path: transcript, tool_name: tool, tool_input: toolInput, tool_use_id: toolUseId }),
      )
    },
  }
  g.start(HANDOFF)
  return g
}

function denied(out: Out, says: string): void {
  assert.ok(out, `denied, saying ${says}`)
  const decision = out.hookSpecificOutput
  assert.equal(decision.hookEventName, 'PreToolUse')
  assert.equal(decision.permissionDecision, 'deny')
  assert.ok(decision.permissionDecisionReason.includes(says), `${decision.permissionDecisionReason} says ${says}`)
}

test('other sessions are left alone', t => {
  const g = guard(t)
  g.start('fix the flaky tray test')
  assert.equal(g.hook('mcp__atlassian__transitionJiraIssue', MOVE), null)
  assert.equal(g.hook('mcp__atlassian__transitionJiraIssue', MOVE, 's1', 'toolu_2'), null)
  assert.equal(g.hook('mcp__atlassian__editJiraIssue', { fields: { summary: 'x' } }), null)
})

test('the first move is allowed, the second denied', t => {
  const g = guard(t)
  assert.equal(g.hook('mcp__atlassian__transitionJiraIssue', MOVE), null)
  g.result('toolu_1', false)
  denied(g.hook('mcp__jira__transitionJiraIssue', { ...MOVE, transition: { id: '31' } }, 's1', 'toolu_2'), 'allows one move')
})

test('the role is the command the prompt runs, not one it mentions', t => {
  const g = guard(t)
  // A tester whose instructions mention the reviewer's command is still a tester.
  g.start('/dominus:test https://acme.atlassian.net/browse/ENG-412 --fix\nFrom the hub: unlike /dominus:review, comment once.')
  denied(g.hook('addCommentToJiraIssue', COMMENT), 'propose the comment')
  g.start('From the hub: Ask first. Unlike /dominus:ticket-work, read only.\n\nMy prompt:\n/dominus:review https://x/pull/1')
  denied(g.hook('transitionJiraIssue', MOVE), 'review skill only reads')
  g.start('<command-message>dominus:ticket-work</command-message>\n<command-name>/dominus:ticket-work</command-name>')
  assert.equal(g.hook('transitionJiraIssue', MOVE), null, 'typed as a slash command')
})

test('a call naming no move is an edit, and the one move may fill its required fields', t => {
  const g = guard(t)
  const sprint = { cloudId: 'https://acme.atlassian.net', issueIdOrKey: 'ENG-412', sprintId: 42 }
  denied(g.hook('transitionJiraIssue', sprint), 'also sets sprintId')
  // The fields its transition requires, which the skill asks the user for.
  assert.equal(g.hook('transitionJiraIssue', { ...MOVE, fields: { resolution: { name: 'Done' } } }), null, 'the move')
  denied(g.hook('transitionJiraIssue', MOVE, 's1', 'toolu_2'), 'one move')
  // A transition whose id can't be read is still the one move.
  g.start(HANDOFF)
  const odd = { ...MOVE, transition: { id: 0 } }
  assert.equal(g.hook('transitionJiraIssue', odd, 's9'), null)
  denied(g.hook('transitionJiraIssue', MOVE, 's9', 'toolu_3'), 'one move')
})

test('moves are counted per session', t => {
  const g = guard(t)
  assert.equal(g.hook('mcp__atlassian__transitionJiraIssue', MOVE), null)
  assert.equal(g.hook('mcp__atlassian__transitionJiraIssue', MOVE, 's2', 'toolu_2'), null)
})

test('a failed move does not use up the move', t => {
  const g = guard(t)
  assert.equal(g.hook('mcp__atlassian__transitionJiraIssue', MOVE), null)
  g.result('toolu_1', true)
  assert.equal(g.hook('mcp__atlassian__transitionJiraIssue', MOVE, 's1', 'toolu_2'), null)
  g.result('toolu_2', false)
  denied(g.hook('mcp__atlassian__transitionJiraIssue', MOVE, 's1', 'toolu_3'), 'one move')
})

test('a move through executeWrite counts', t => {
  const g = guard(t)
  assert.equal(g.hook('mcp__atlassian__transitionJiraIssue', MOVE), null)
  denied(g.hook('mcp__atlassian__executeWrite', { toolName: 'transitionJiraIssue', arguments: MOVE }, 's1', 'toolu_2'), 'one move')
})

test('an assignee-only edit is allowed', t => {
  const g = guard(t)
  for (const args of [
    { cloudId: 'acme', issueIdOrKey: 'ENG-412', fields: { assignee: ASSIGN } },
    { issueIdOrKey: 'ENG-412', assignee: ASSIGN },
    { issueIdOrKey: 'ENG-412', fields: JSON.stringify({ assignee: ASSIGN }) },
  ]) {
    assert.equal(g.hook('mcp__atlassian__editJiraIssue', args), null, JSON.stringify(args))
  }
})

test('an edit with other fields is denied', t => {
  const g = guard(t)
  for (const args of [
    { issueIdOrKey: 'ENG-412', fields: { assignee: ASSIGN, summary: 'Retry payouts' } },
    { issueIdOrKey: 'ENG-412', summary: 'Retry payouts' },
    { issueIdOrKey: 'ENG-412', update: { summary: [{ set: 'Retry payouts' }] } },
  ]) {
    denied(g.hook('mcp__atlassian__editJiraIssue', args), 'summary')
  }
})

test('the Atlassian plugin is held to the same rules', t => {
  const g = guard(t)
  const plugin = 'mcp__plugin_atlassian_atlassian__'
  const move = { cloudId: 'https://acme.atlassian.net', issueIdOrKey: 'ENG-412', transitionId: '21' }
  assert.equal(g.hook(`${plugin}transitionJiraIssue`, move), null)
  g.result('toolu_1', false)
  denied(g.hook(`${plugin}transitionJiraIssue`, move, 's1', 'toolu_2'), 'one move')
  const moves = JSON.parse(readFileSync(join(g.root, 'run', 'agent-hub', 'ticket-guard', 's1.json'), 'utf8'))
  assert.equal(moves[0].transition, '21')
  const edit = { issueIdOrKey: 'ENG-412', fields: { assignee: ASSIGN }, actionSource: 'model_tool_call' }
  assert.equal(g.hook(`${plugin}editJiraIssue`, edit), null)
  const extra = { issueIdOrKey: 'ENG-412', additional_fields: { 'Story Points': 8 } }
  denied(g.hook(`${plugin}editJiraIssue`, extra), 'Story Points')
})

test('an edit through executeWrite inputs is checked', t => {
  const g = guard(t)
  const call = { name: 'editJiraIssue', cloudId: 'acme', inputs: { issueIdOrKey: 'ENG-412', fields: { summary: 'Retry payouts' } } }
  denied(g.hook('mcp__plugin_atlassian_atlassian__executeWrite', call), 'summary')
})

test('executeDestructive is unwrapped like executeWrite', t => {
  const g = guard(t)
  const plugin = 'mcp__plugin_atlassian_atlassian__'
  assert.equal(g.hook(`${plugin}transitionJiraIssue`, MOVE), null)
  const call = { name: 'transitionJiraIssue', cloudId: 'acme', inputs: MOVE }
  denied(g.hook(`${plugin}executeDestructive`, call, 's1', 'toolu_2'), 'one move')
  const edit = { name: 'editJiraIssue', cloudId: 'acme', inputs: { issueIdOrKey: 'ENG-412', fields: { summary: 'Retry payouts' } } }
  denied(g.hook(`${plugin}executeDestructive`, edit), 'summary')
  const comment = { name: 'addOrEditJiraIssueComment', inputs: { ...COMMENT, commentId: '10042' } }
  denied(g.hook(`${plugin}executeDestructive`, comment), 'never edits a comment')
})

test('the hook runs on both execute tools, through the Node shim', () => {
  type Entry = { matcher: string; hooks: { command: string }[] }
  const entries: Entry[] = JSON.parse(readFileSync(join(PLUGIN, 'hooks', 'hooks.json'), 'utf8')).hooks.PreToolUse
  const entry = entries.find(e => e.hooks.some(h => h.command.includes('ticket-guard')))
  assert.ok(entry)
  // biome-ignore lint/suspicious/noTemplateCurlyInString: Claude Code's own variable, written as hooks.json has it
  // Its own failure lets the call through, as a guard of one move should.
  assert.ok(entry.hooks.some(h => h.command === '$HOME/.local/share/dominus/backend/bin/dominus-hook ${CLAUDE_PLUGIN_ROOT}/hooks/ticket-guard.ts || true'))
  for (const tool of ['executeWrite', 'executeDestructive']) assert.match(`mcp__plugin_atlassian_atlassian__${tool}`, new RegExp(`^(?:${entry.matcher})$`))
})

test('the v2 comment tool is guarded', t => {
  const g = guard(t)
  g.start('/dominus:review https://acme.atlassian.net/browse/ENG-412 --feedback')
  denied(g.hook('mcp__atlassian__addOrEditJiraIssueComment', COMMENT), "doesn't comment")
  g.start('/dominus:test https://acme.atlassian.net/browse/ENG-412 --fix')
  denied(g.hook('mcp__plugin_atlassian_atlassian__addOrEditJiraIssueComment', COMMENT, 't1'), 'propose the comment')
})

test('no session edits a comment already there', t => {
  const g = guard(t)
  for (const skill of ['ticket-work', 'test']) {
    g.start(`/dominus:${skill} https://acme.atlassian.net/browse/ENG-412`)
    denied(g.hook('mcp__atlassian__addOrEditJiraIssueComment', { ...COMMENT, commentId: '10042' }, skill), `The ${skill} skill never edits a comment`)
  }
})

test('other tools pass', t => {
  const g = guard(t)
  assert.equal(g.hook('mcp__atlassian__executeWrite', { toolName: 'lookupJiraAccountId' }), null)
})

test('malformed input is allowed and logged', t => {
  const g = guard(t)
  assert.equal(g.runHook('{not json'), null)
  assert.ok(readFileSync(join(g.logs, 'ticket_guard.log'), 'utf8').includes('WARN ticket_guard: check failed'))
})

test('a move that carries a comment is denied', t => {
  const g = guard(t)
  const move = { ...MOVE, update: { comment: [{ add: { body: 'Started.' } }] } }
  denied(g.hook('mcp__atlassian__transitionJiraIssue', move), 'propose the comment')
})

test('a worker proposes a comment rather than posting it', t => {
  const g = guard(t)
  denied(g.hook('mcp__atlassian__addCommentToJiraIssue', COMMENT), 'propose the comment')
})

test('review and test sessions never move or edit', t => {
  const g = guard(t)
  for (const skill of ['review', 'test']) {
    g.start(`/dominus:${skill} https://acme.atlassian.net/browse/ENG-412 --fix\nTicket: ENG-412 (jira)`)
    denied(g.hook('mcp__atlassian__transitionJiraIssue', MOVE, skill), 'only reads')
    const edit = { issueIdOrKey: 'ENG-412', fields: { assignee: ASSIGN } }
    denied(g.hook('mcp__atlassian__editJiraIssue', edit, skill), 'only reads')
  }
})

test('a review session never comments', t => {
  const g = guard(t)
  g.start('/dominus:review https://acme.atlassian.net/browse/ENG-412 --feedback')
  denied(g.hook('mcp__atlassian__addCommentToJiraIssue', COMMENT), "doesn't comment")
})

test('a test session proposes its evidence rather than posting it', t => {
  const g = guard(t)
  g.start('/dominus:test https://acme.atlassian.net/browse/ENG-412 --fix')
  for (const tool of ['mcp__atlassian__addCommentToJiraIssue', 'mcp__atlassian__addOrEditJiraIssueComment']) {
    denied(g.hook(tool, COMMENT), 'the hub posts exactly the text the user approves')
  }
  const wrapped = { name: 'addCommentToJiraIssue', inputs: COMMENT }
  denied(g.hook('mcp__atlassian__executeWrite', wrapped), 'propose the comment')
})

test('a missing transcript is allowed', t => {
  const g = guard(t)
  rmSync(g.transcript)
  assert.equal(g.hook('mcp__atlassian__transitionJiraIssue', MOVE), null)
})

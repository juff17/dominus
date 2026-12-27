import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { SITE_URL } from '../../../tests/fixtures/names.ts'

type Box = { root: string; env: Record<string, string>; cleanup(): void }
const { sandbox }: { sandbox(name: string): Box } = await import(new URL('../../../tests/harness.mjs', import.meta.url).href)

type Input = Record<string, unknown>
type Out = { hookSpecificOutput: { hookEventName: string; permissionDecision: string; permissionDecisionReason: string } } | null

const PLUGIN = fileURLToPath(new URL('..', import.meta.url))
const HOOK = join(PLUGIN, 'hooks', 'ticket-guard.ts')
const HANDOFF = `/dominus:ticket-work https://acme.atlassian.net/browse/ENG-412
Ticket: ENG-412 (jira)
Link: https://acme.atlassian.net/browse/ENG-412
Site: https://acme.atlassian.net
Status: In Progress
Board: Payments, Sprint 42
Role: worker
Folder: ~/projects`
const MOVE = { cloudId: SITE_URL, issueIdOrKey: 'ENG-412', transition: { id: '21' } }
const ASSIGN = { accountId: '5b10ac8d82e05b22cc7d4ef5' }
const COMMENT = { cloudId: SITE_URL, issueIdOrKey: 'ENG-412', commentBody: 'Tested on abc1234: all pass.' }

type Guard = {
  root: string
  logs: string
  start(prompt: string): void
  runHook(stdin: string, extra?: Record<string, string>): Out
  hook(tool: string, toolInput: Input, session?: string, toolUseId?: string, extra?: Record<string, string>): Out
  transcript: string
}

function guard(t: TestContext): Guard {
  const box = sandbox('ticket-guard')
  t.after(() => box.cleanup())
  const logs = join(box.root, 'logs')
  const env: Record<string, string> = { ...box.env, XDG_RUNTIME_DIR: join(box.root, 'run'), AGENT_HUB_LOG_DIR: logs }
  delete env.CLAUDE_CODE_SESSION_ID
  delete env.DOMINUS_TICKET_ROLE
  const transcript = join(box.root, 'session.jsonl')
  const g: Guard = {
    root: box.root,
    logs,
    transcript,
    start(prompt) {
      const entries = [
        { type: 'user', isMeta: true, message: { role: 'user', content: 'Caveat: local commands' } },
        { type: 'user', message: { role: 'user', content: prompt } },
      ]
      writeFileSync(transcript, entries.map(e => `${JSON.stringify(e)}\n`).join(''))
    },
    runHook(stdin, extra = {}) {
      const r = spawnSync(process.execPath, [HOOK], { input: stdin, env: { ...env, ...extra }, encoding: 'utf8', timeout: 30_000 })
      assert.equal(r.status, 0, r.stderr)
      return r.stdout.trim() ? JSON.parse(r.stdout) : null
    },
    hook(tool, toolInput, session = 's1', toolUseId = 'toolu_1', extra = {}) {
      return g.runHook(
        JSON.stringify({ hook_event_name: 'PreToolUse', session_id: session, transcript_path: transcript, tool_name: tool, tool_input: toolInput, tool_use_id: toolUseId }),
        extra,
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
  assert.equal(g.hook('mcp__atlassian__editJiraIssue', { fields: { summary: 'x' } }), null)
  g.start('Ticket: ENG-412 (jira) is the one I mean, move it please')
  assert.equal(g.hook('mcp__atlassian__transitionJiraIssue', MOVE), null, 'a facts line alone is not a hand-off')
})

test('a ticket session never moves the ticket', t => {
  const g = guard(t)
  denied(g.hook('mcp__atlassian__transitionJiraIssue', MOVE), 'Dominus moves the ticket')
  denied(g.hook('mcp__plugin_atlassian_atlassian__transitionJiraIssue', { ...MOVE, transitionId: '21' }), 'leaves the ticket')
  denied(g.hook('mcp__atlassian__executeWrite', { toolName: 'transitionJiraIssue', arguments: MOVE }), 'Dominus moves')
  denied(g.hook('mcp__plugin_atlassian_atlassian__executeDestructive', { name: 'transitionJiraIssue', cloudId: 'acme', inputs: MOVE }), 'Dominus moves')
})

test('the hub marker guards any skill', t => {
  const g = guard(t)
  g.start('/my-own:worker https://acme.atlassian.net/browse/ENG-412')
  assert.equal(g.hook('transitionJiraIssue', MOVE), null, 'no marker, no hub facts')
  denied(g.hook('transitionJiraIssue', MOVE, 's1', 'toolu_1', { DOMINUS_TICKET_ROLE: 'work' }), 'Dominus moves')
  const edit = { issueIdOrKey: 'ENG-412', fields: { assignee: ASSIGN } }
  assert.equal(g.hook('editJiraIssue', edit, 's1', 'toolu_1', { DOMINUS_TICKET_ROLE: 'work' }), null)
  denied(g.hook('editJiraIssue', edit, 's1', 'toolu_1', { DOMINUS_TICKET_ROLE: 'review' }), 'only reads')
  denied(g.hook('addCommentToJiraIssue', COMMENT, 's1', 'toolu_1', { DOMINUS_TICKET_ROLE: 'review' }), 'propose the comment')
  assert.equal(g.hook('editJiraIssue', edit, 's1', 'toolu_1', { DOMINUS_TICKET_ROLE: 'test' }), null, 'a tester is no marker any more')
  assert.equal(g.hook('transitionJiraIssue', MOVE, 's1', 'toolu_1', { DOMINUS_TICKET_ROLE: 'other' }), null, 'an unknown role is no marker')
})

test("the hub's facts shape guards a resumed session with any skill", t => {
  const g = guard(t)
  g.start(HANDOFF.replace('/dominus:ticket-work', '/my-own:worker'))
  denied(g.hook('transitionJiraIssue', MOVE), 'Dominus moves')
  assert.equal(g.hook('editJiraIssue', { issueIdOrKey: 'ENG-412', assignee: ASSIGN }), null, 'a worker may set the assignee')
  g.start(HANDOFF.replace('/dominus:ticket-work', '/my-own:checker').replace('worker', 'reviewer'))
  denied(g.hook('editJiraIssue', { issueIdOrKey: 'ENG-412', assignee: ASSIGN }), 'only reads')
  denied(g.hook('addCommentToJiraIssue', COMMENT), 'propose the comment')
  const [first, ...facts] = HANDOFF.split('\n')
  g.start(`<command-message>my-own:worker</command-message>\n<command-name>/my-own:worker</command-name>\n<command-args>${first.split(' ')[1]}\n${facts.join('\n')}</command-args>`)
  denied(g.hook('transitionJiraIssue', MOVE), 'Dominus moves')
})

test('a session started before the role was a fact is still guarded by its hub line', t => {
  const g = guard(t)
  g.start(HANDOFF.replace('/dominus:ticket-work', '/my-own:worker').replace('Role: worker\n', '') + '\nFrom the hub: be careful.')
  denied(g.hook('transitionJiraIssue', MOVE), 'Dominus moves')
  g.start(`/my-own:checker https://acme.atlassian.net/browse/ENG-412 --fix\nTicket: ENG-412 (jira)\nFrom the hub: be careful.`)
  denied(g.hook('editJiraIssue', { issueIdOrKey: 'ENG-412', assignee: ASSIGN }), 'only reads')
  denied(g.hook('addCommentToJiraIssue', COMMENT), 'propose the comment')
})

test('the role is the command the prompt runs, not one it mentions', t => {
  const g = guard(t)
  g.start('/dominus:test https://acme.atlassian.net/browse/ENG-412 --fix\nFrom the hub: unlike /dominus:review, comment once.')
  denied(g.hook('addCommentToJiraIssue', COMMENT), 'propose the comment')
  g.start('From the hub: Ask first. Unlike /dominus:ticket-work, read only.\n\nMy prompt:\n/dominus:review https://x/pull/1')
  denied(g.hook('editJiraIssue', { issueIdOrKey: 'ENG-412', assignee: ASSIGN }), 'only reads')
  g.start('<command-message>dominus:ticket-work</command-message>\n<command-name>/dominus:ticket-work</command-name>')
  assert.equal(g.hook('editJiraIssue', { issueIdOrKey: 'ENG-412', assignee: ASSIGN }), null, 'typed as a slash command')
})

test('an assignee-only edit is allowed', t => {
  const g = guard(t)
  for (const args of [
    { cloudId: 'acme', issueIdOrKey: 'ENG-412', fields: { assignee: ASSIGN } },
    { issueIdOrKey: 'ENG-412', assignee: ASSIGN },
    { issueIdOrKey: 'ENG-412', fields: JSON.stringify({ assignee: ASSIGN }) },
    { issueIdOrKey: 'ENG-412', fields: { assignee: ASSIGN }, actionSource: 'model_tool_call' },
  ]) {
    assert.equal(g.hook('mcp__plugin_atlassian_atlassian__editJiraIssue', args), null, JSON.stringify(args))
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
  denied(g.hook('mcp__plugin_atlassian_atlassian__editJiraIssue', { issueIdOrKey: 'ENG-412', additional_fields: { 'Story Points': 8 } }), 'Story Points')
})

test('an edit through executeWrite or executeDestructive inputs is checked', t => {
  const g = guard(t)
  const call = { name: 'editJiraIssue', cloudId: 'acme', inputs: { issueIdOrKey: 'ENG-412', fields: { summary: 'Retry payouts' } } }
  denied(g.hook('mcp__plugin_atlassian_atlassian__executeWrite', call), 'summary')
  denied(g.hook('mcp__plugin_atlassian_atlassian__executeDestructive', call), 'summary')
  const comment = { name: 'addOrEditJiraIssueComment', inputs: { ...COMMENT, commentId: '10042' } }
  denied(g.hook('mcp__plugin_atlassian_atlassian__executeDestructive', comment), 'never edits a comment')
})

test('the hook runs on both execute tools, through the Node shim', () => {
  type Entry = { matcher: string; hooks: { command: string }[] }
  const entries: Entry[] = JSON.parse(readFileSync(join(PLUGIN, 'hooks', 'hooks.json'), 'utf8')).hooks.PreToolUse
  const entry = entries.find(e => e.hooks.some(h => h.command.includes('ticket-guard')))
  assert.ok(entry)
  // biome-ignore lint/suspicious/noTemplateCurlyInString: Claude Code's own variable, written as hooks.json has it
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
    denied(g.hook('mcp__atlassian__addOrEditJiraIssueComment', { ...COMMENT, commentId: '10042' }, skill), 'never edits a comment')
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

test('a move that carries a comment is denied as a comment', t => {
  const g = guard(t)
  const move = { ...MOVE, update: { comment: [{ add: { body: 'Started.' } }] } }
  denied(g.hook('mcp__atlassian__transitionJiraIssue', move), 'propose the comment')
})

test('a worker proposes a comment rather than posting it', t => {
  const g = guard(t)
  denied(g.hook('mcp__atlassian__addCommentToJiraIssue', COMMENT), 'propose the comment')
})

test('review, test and check sessions never move or edit', t => {
  const g = guard(t)
  for (const skill of ['review', 'test', 'check']) {
    g.start(`/dominus:${skill} https://acme.atlassian.net/browse/ENG-412 --fix\nTicket: ENG-412 (jira)`)
    denied(g.hook('mcp__atlassian__transitionJiraIssue', MOVE, skill), 'Dominus moves')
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

test('a check session proposes its evidence rather than posting it', t => {
  const g = guard(t)
  g.start('/dominus:check https://acme.atlassian.net/browse/ENG-412')
  denied(g.hook('mcp__atlassian__addCommentToJiraIssue', COMMENT), 'propose the comment')
})

test('a missing transcript is allowed', t => {
  const g = guard(t)
  rmSync(g.transcript)
  assert.equal(g.hook('mcp__atlassian__transitionJiraIssue', MOVE), null)
})

test('a write is caught under any of the names a call gives, not only the first', t => {
  const g = guard(t)
  for (const decoy of ['toolName', 'tool_name', 'tool'])
    denied(g.hook('mcp__atlassian__executeWrite', { [decoy]: 'getJiraIssue', name: 'transitionJiraIssue', inputs: { issueIdOrKey: 'ENG-1', transition: { id: '31' } } }), "leaves the ticket's status")
  const mine = { issueIdOrKey: 'ENG-1', fields: { assignee: 'me' } }
  denied(g.hook('mcp__atlassian__executeWrite', { name: 'editJiraIssue', inputs: { issueIdOrKey: 'ENG-1', fields: { summary: 'x' } }, arguments: mine }), 'also sets summary')
  assert.equal(g.hook('mcp__atlassian__executeWrite', { name: 'editJiraIssue', inputs: mine }), null)
})

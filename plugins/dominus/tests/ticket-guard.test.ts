import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'

import { SITE_URL } from '../../../tests/fixtures/names.ts'
import { main } from '../lib/ts/ticket-guard.ts'
import { type Env, type Input, PLUGIN, sandbox, within } from '../../../tests/guard-box.ts'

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
  env: Env
  decide(stdin: string, extra?: Env): string | null
  hook(tool: string, toolInput: Input, session?: string, toolUseId?: string, extra?: Env): string | null
  transcript: string
}

function guard(t: TestContext): Guard {
  const box = sandbox('ticket-guard')
  t.after(() => box.cleanup())
  const logs = join(box.root, 'logs')
  const env: Env = { ...box.env, XDG_RUNTIME_DIR: join(box.root, 'run'), AGENT_HUB_LOG_DIR: logs }
  delete env.CLAUDE_CODE_SESSION_ID
  delete env.DOMINUS_TICKET_ROLE
  const transcript = join(box.root, 'session.jsonl')
  const g: Guard = {
    root: box.root,
    logs,
    env,
    transcript,
    start(prompt) {
      const entries = [
        { type: 'user', isMeta: true, message: { role: 'user', content: 'Caveat: local commands' } },
        { type: 'user', message: { role: 'user', content: prompt } },
      ]
      writeFileSync(transcript, entries.map(e => `${JSON.stringify(e)}\n`).join(''))
    },
    decide: (stdin, extra = {}) => within({ ...env, ...extra }, () => main(() => stdin)),
    hook(tool, toolInput, session = 's1', toolUseId = 'toolu_1', extra = {}) {
      return g.decide(
        JSON.stringify({ hook_event_name: 'PreToolUse', session_id: session, transcript_path: transcript, tool_name: tool, tool_input: toolInput, tool_use_id: toolUseId }),
        extra,
      )
    },
  }
  g.start(HANDOFF)
  return g
}

function denied(reason: string | null, says: string): void {
  assert.ok(reason, `denied, saying ${says}`)
  assert.ok(reason.includes(says), `${reason} says ${says}`)
}

test('the hook Claude Code runs denies with the reason, and prints nothing when it allows', t => {
  const g = guard(t)
  const run = (tool: string): string => {
    const input = JSON.stringify({ hook_event_name: 'PreToolUse', transcript_path: g.transcript, tool_name: tool, tool_input: MOVE })
    const r = spawnSync(process.execPath, [HOOK], { input, env: g.env, encoding: 'utf8', timeout: 30_000 })
    assert.equal(r.status, 0, r.stderr)
    return r.stdout
  }
  const { hookSpecificOutput: out } = JSON.parse(run('mcp__atlassian__transitionJiraIssue'))
  assert.deepEqual([out.hookEventName, out.permissionDecision], ['PreToolUse', 'deny'])
  denied(out.permissionDecisionReason, 'Dominus moves the ticket')
  assert.equal(run('mcp__atlassian__getJiraIssue'), '')
})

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

test('a hand-off that names no skill is guarded by its link and role', t => {
  const g = guard(t)
  g.start(HANDOFF.replace('/dominus:ticket-work ', ''))
  denied(g.hook('transitionJiraIssue', MOVE), 'Dominus moves')
  assert.equal(g.hook('editJiraIssue', { issueIdOrKey: 'ENG-412', assignee: ASSIGN }), null, 'a worker may set the assignee')
  g.start(HANDOFF.replace('/dominus:ticket-work ', '').replace('ENG-412\n', 'ENG-412 --test-only --fix\n').replace('worker', 'reviewer'))
  denied(g.hook('editJiraIssue', { issueIdOrKey: 'ENG-412', assignee: ASSIGN }), 'only reads')
  g.start('https://x/pull/1 --review-only --feedback\nRole: reviewer\nRepo: ~/projects/payments')
  denied(g.hook('transitionJiraIssue', MOVE), 'Dominus moves')
  denied(g.hook('addCommentToJiraIssue', COMMENT), 'propose the comment')
  for (const typed of ['https://x/pull/1 --feedback', 'https://x/pull/1 move its ticket\nRole: reviewer', 'Move it, see https://x/pull/1\nRole: reviewer']) {
    g.start(typed)
    assert.equal(g.hook('transitionJiraIssue', MOVE), null, typed)
  }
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
  g.start('<command-message>dominus:check</command-message>\n<command-name>/dominus:check</command-name>')
  denied(g.hook('transitionJiraIssue', MOVE), 'Dominus moves')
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
  assert.ok(entry.hooks.some(h => h.command === `$HOME/.local/share/dominus/backend/bin/dominus-hook \${CLAUDE_PLUGIN_ROOT}/hooks/ticket-guard.ts || true`))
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
  assert.equal(g.decide('{not json'), null)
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

const edit = (fields: unknown): Input => ({ issueIdOrKey: 'ENG-412', fields })

test('fields sent as text are read, and text that is no JSON counts as a field', t => {
  const g = guard(t)
  denied(g.hook('editJiraIssue', edit(JSON.stringify({ summary: 'x' }))), 'also sets summary')
  denied(g.hook('editJiraIssue', edit('summary=x')), 'also sets fields')
  for (const empty of [null, '', [], {}]) assert.equal(g.hook('editJiraIssue', edit(empty)), null, JSON.stringify(empty))
})

test('the other fields are named in order', t => {
  const g = guard(t)
  for (const names of [['b', 'ab', 'assignee', 'a', 'B'], ['B', 'a', 'ab', 'b'], ['b', 'a', 'B', 'ab']]) denied(g.hook('editJiraIssue', edit(Object.fromEntries(names.map(name => [name, 1])))), 'also sets B, a, ab, b.')
})

test('an empty comment id is a new comment, and any other is an edit', t => {
  const g = guard(t)
  for (const commentId of [null, false, 0, '', [], {}]) denied(g.hook('addOrEditJiraIssueComment', { ...COMMENT, commentId }), 'propose the comment')
  for (const commentId of [true, 5, '5', [5], { id: 5 }]) denied(g.hook('addOrEditJiraIssueComment', { ...COMMENT, commentId }), 'never edits a comment')
})

test('a prompt kept as blocks is read, and one of another shape is not', t => {
  const g = guard(t)
  const write = (content: unknown): void => writeFileSync(g.transcript, `not json\n${JSON.stringify({ type: 'user', message: { content } })}\n`)
  write([{ type: 'image' }, { type: 'text', text: HANDOFF }])
  denied(g.hook('transitionJiraIssue', MOVE), 'Dominus moves')
  write({ type: 'text', text: HANDOFF })
  assert.equal(g.hook('transitionJiraIssue', MOVE), null)
  assert.ok(!readFileSync(join(g.logs, 'ticket_guard.log'), 'utf8').includes('check failed'))
})

test('a tool is told by the name after its server’s, even with no server', t => {
  denied(guard(t).hook('__transitionJiraIssue', MOVE), 'Dominus moves')
})

test('a decision is logged with the ticket and how long it took, and bad input with its error', t => {
  const g = guard(t)
  const debug = { AGENT_HUB_LOG_LEVEL: 'debug' }
  const last = (message: string): Record<string, unknown> => {
    const line = readFileSync(join(g.logs, 'ticket_guard.log'), 'utf8').split('\n').findLast(l => l.includes(message))
    assert.ok(line, message)
    return JSON.parse(line.slice(line.indexOf('{')))
  }
  g.hook('transitionJiraIssue', { issueKey: 'ENG-7' })
  assert.deepEqual([last('move denied').id, typeof last('move denied').ms], ['ENG-7', 'number'])
  g.hook('transitionJiraIssue', { issueIdOrKey: 'ENG-8' })
  assert.equal(last('move denied').id, 'ENG-8')
  g.hook('executeWrite', { name: 'getJiraIssue', inputs: 'not json' }, 's1', 't1', debug)
  assert.equal(last('argument kept as text').err, 'SyntaxError')
  for (const input of [{ tool_input: MOVE }, { tool_name: 'transitionJiraIssue' }]) {
    assert.equal(g.decide(JSON.stringify(input)), null)
    assert.equal(last('check failed').err, 'tool_name or tool_input missing')
    rmSync(join(g.logs, 'ticket_guard.log'))
  }
})

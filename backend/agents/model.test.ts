import assert from 'node:assert/strict'
import { test } from 'node:test'
import { type AgentState, classify, describeTool, lastSaid, monitorProcess, pairParked, repoOf } from './classify.ts'
import type { Session } from './sessions.ts'
import { type Subagent, readLines } from './tail.ts'
import { type Transcript, addEntry, emptyTranscript, eventTag, parseNotification } from './transcript.ts'
import { counts, monitorsOf, watches } from './board.ts'
import { type LaunchPlan, type LaunchSpec, MONITORS, ROLES, Role, coderRefusal, jobIdOf, launch, ticketSessionOf } from './launch.ts'
import { agentSettings, monitorSettings } from './shared-settings.ts'
import { pullUrl, REPO_NAME } from '../../tests/fixtures/names.ts'

const SHARED = (role: string) => agentSettings(false, { DOMINUS_ROLE: role })
import { clean } from '../core/plain.ts'
import { promptLine } from './text.ts'
import { systemPrompt } from '../settings/prompts.ts'
import { type BgChild, BgTimeout, startBg } from './launch.ts'
import { EventEmitter } from 'node:events'
import { lanes } from './lanes-fixture.test.ts'
import { GENERAL, READ_ONLY, SKILL_ARGS, workSkillLine } from '../core/prompts/shared.ts'
import { ROLE_LINE, TICKET_CORE } from '../core/prompts/ticket.ts'
import { launchSpec } from '../../tests/fixtures/launch-spec.ts'

const SYSTEM = ['--append-system-prompt', systemPrompt([GENERAL])]
const systemOf = (argv: readonly string[]): string => (argv.includes('--append-system-prompt') ? argv[argv.indexOf('--append-system-prompt') + 1] : '')

process.env.AGENT_HUB_SETTINGS = '/nonexistent/agent-hub/settings.json'
process.env.AGENT_HUB_PROMPTS = '/nonexistent/agent-hub/prompts'

const ts = (s: number) => new Date(Date.UTC(2026, 10, 7, 12, 0, s)).toISOString()
const at = (s: number) => Date.parse(ts(s))
const user = (s: number, content: unknown, extra = {}) => ({ type: 'user', timestamp: ts(s), message: { role: 'user', content }, ...extra })
const assistant = (s: number, content: unknown, extra = {}) => ({
  type: 'assistant',
  timestamp: ts(s),
  message: { role: 'assistant', model: 'claude-opus-5-5', content, usage: { input_tokens: 10, cache_read_input_tokens: 84000, cache_creation_input_tokens: 0 }, ...extra },
})
const tool = (id: string, name: string, input: Record<string, unknown>) => ({ type: 'tool_use', id, name, input })
const result = (id: string, content: unknown = 'ok') => ({ type: 'tool_result', tool_use_id: id, content })
const feed = (entries: unknown[]) => entries.reduce<Transcript>((t, e) => (addEntry(t, e), t), emptyTranscript())
const session = (status: string, extra: Partial<Session> = {}): Session => ({ sessionId: 's1', pid: 1, cwd: '/home/u/projects/jigsaw', kind: 'interactive', status, statusUpdatedAt: at(0), startedAt: at(0), ...extra })

const notification = (task: string, line: string) =>
  `<task-notification>\n<task-id>${task}</task-id>\n<summary>Monitor event: "PR #1 pipeline"</summary>\n<event>${line}</event>\n</task-notification>`

const babysit = [
  user(1, 'babysit https://github.com/u/r/pull/1'),
  assistant(2, [tool('m1', 'Monitor', { command: 'python3 -u /s/watch_pr.py https://github.com/u/r/pull/1 --session 1 2>&1', description: 'PR #1 pipeline' })]),
  user(3, [result('m1', 'Monitor started (task b5sky, expires in 30m unless the source ends first)')]),
  { type: 'queue-operation', operation: 'enqueue', timestamp: ts(4), content: notification('b5sky', '[watch] attached https://github.com/u/r/pull/1 -&gt; main') },
  user(5, notification('b5sky', '[watch] attached https://github.com/u/r/pull/1 -&gt; main')),
  assistant(6, [{ type: 'text', text: 'Watching PR #1.' }], { stop_reason: 'end_turn' }),
]

test('a Monitor refused or failing arms nothing, and a prompt that starts with < is a prompt', () => {
  const t = feed([
    user(1, '<Button> on settings is misaligned'),
    assistant(2, [tool('m1', 'Monitor', { command: 'x', description: 'logs' })]),
    user(3, [{ ...result('m1', 'The user said: finish the task first'), is_error: true }]),
  ])
  assert.equal(t.prompt!.text, '<Button> on settings is misaligned')
  assert.deepEqual(Object.keys(t.monitors), [])
  addEntry(t, user(4, '<system-reminder>x</system-reminder>'))
  assert.equal(t.prompt!.text, '<Button> on settings is misaligned')
})

test('the transcript gives the prompt, the running tool and the context', () => {
  const t = feed([
    user(1, 'let rm in worktrees skip the prompt'),
    assistant(2, [{ type: 'text', text: 'I will read the guard.' }]),
    assistant(3, [tool('t1', 'Bash', { command: 'bats test/rm-guard.bats\nexit' })]),
  ])
  assert.equal(t.prompt!.text, 'let rm in worktrees skip the prompt')
  assert.deepEqual(t.tools.map(c => c.name), ['Bash'])
  assert.equal(t.ctx, 84010)
  assert.equal(describeTool(t.tools[0]), 'Bash(bats test/rm-guard.bats ⏎+1)')
  addEntry(t, user(4, [result('t1')]))
  assert.deepEqual(t.tools, [])
})

test('a compaction lowers the context at once, and the next reply gives the real figure', () => {
  const usage = (n: number) => ({ usage: { input_tokens: n, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } })
  const compacted = (postTokens?: number) => ({ type: 'system', subtype: 'compact_boundary', timestamp: ts(4), compactMetadata: { trigger: 'manual', preTokens: 700_000, postTokens } })
  const read = (t: Transcript, ...entries: unknown[]) => readLines(t, entries.map(e => JSON.stringify(e)).join('\n'))
  const t = emptyTranscript()
  read(t, user(1, 'go'), assistant(2, [], usage(47_000)), assistant(3, [], usage(699_000)), compacted(32_000))
  assert.equal(t.ctx, 79_000, 'what was kept, plus the system prompt and tools the first request carried')
  read(t, assistant(5, [], usage(75_000)))
  assert.equal(t.ctx, 75_000)
  read(t, compacted())
  assert.equal(t.ctx, 75_000, 'a compaction with no figure changes nothing')

  const forked = emptyTranscript()
  read(forked, assistant(2, [], usage(360_000)), assistant(3, [], usage(371_000)), compacted(31_000))
  assert.equal(forked.ctx, 31_000, 'a session that opened full has no small first request to add')
})

test('calls made together stay pending until each one’s own result, and a prompt ends them all', () => {
  const t = feed([user(1, 'go'), assistant(2, [tool('a', 'Bash', { command: 'rm -rf build' }), tool('b', 'Read', { file_path: '/x' })])])
  assert.deepEqual(t.tools.map(c => c.id), ['a', 'b'])
  addEntry(t, user(3, [result('b')]))
  assert.deepEqual(t.tools.map(c => c.id), ['a'], 'the later call finishing leaves the earlier one pending')
  addEntry(t, user(4, '[Request interrupted by user]'))
  assert.deepEqual(t.tools, [])
  addEntry(t, assistant(5, [tool('c', 'Bash', { command: 'make' })]))
  addEntry(t, user(6, [{ type: 'text', text: '[Request interrupted by user for tool use]' }]))
  assert.deepEqual(t.tools, [])
})

test('a turn cut short by a lost connection or a restart is told from one that ended, was interrupted or hit a limit', () => {
  const failed = (apiError: string) => ({ ...assistant(5, [{ type: 'text', text: 'API Error' }], { stop_reason: 'stop_sequence', model: '<synthetic>' }), isApiErrorMessage: true, apiError })
  const working = [user(1, 'go'), assistant(2, [tool('a', 'Bash', { command: 'make' })], { stop_reason: 'tool_use' })]
  const reopened = { ...assistant(9, [{ type: 'text', text: 'No response requested.' }], { stop_reason: 'stop_sequence', model: '<synthetic>' }), isApiErrorMessage: false }
  const cut = (entries: unknown[], startedAt = at(0), status = 'idle') => classify({ session: session(status, { startedAt }), t: feed(entries) }).cut
  assert.equal(cut([...working, failed('connection_failed')]), true)
  assert.equal(cut([...working, failed('connection_failed')], at(0), 'busy'), undefined, 'Claude Code is trying again itself')
  assert.equal(cut([...working, failed('usage_limit_reached')]), undefined)
  assert.equal(cut(working), undefined, 'the process that had the turn still runs')
  assert.equal(cut(working, at(8)), true, 'a new process never took the turn up')
  assert.equal(cut([user(1, 'go')], at(8)), true)
  assert.equal(cut([...working, user(9, [result('a')]), reopened], at(8)), true, 'what Claude Code writes on reopening ends nothing')
  assert.equal(cut([...working, user(3, '[Request interrupted by user]')], at(8)), undefined)
  assert.equal(cut([...working, assistant(3, [{ type: 'text', text: 'Done.' }], { stop_reason: 'end_turn' })], at(8)), undefined)
  assert.equal(cut([...working, failed('connection_failed'), user(6, 'continue')]), undefined)
  assert.equal(cut([user(1, '<command-name>/compact</command-name>')], at(8)), undefined)
  assert.equal(cut([...babysit, user(7, notification('b5sky', '[failed] test'))], at(8)), true, 'a monitor event it never got to')
})

test('a turn that leads with a wrapper block is still the person’s prompt', () => {
  const t = feed([user(1, [{ type: 'text', text: '<ide_selection>lines 3-9</ide_selection>' }, { type: 'text', text: 'fix this' }])])
  assert.equal(t.prompt?.text, 'fix this')
})

test('slash commands count as prompts, tool results that carry text do not', () => {
  const t = feed([user(1, '<command-name>/fork</command-name>\n<command-args>now</command-args>')])
  assert.equal(t.prompt!.text, '/fork now')
  addEntry(t, user(2, [result('x', 'Launching skill'), { type: 'text', text: 'Base directory for this skill' }]))
  assert.equal(t.prompt!.text, '/fork now')
  addEntry(t, user(3, '<system-reminder>hi</system-reminder>'))
  assert.equal(t.prompt!.text, '/fork now')
})

test('file tools show their path relative to the session folder', () => {
  assert.equal(describeTool({ name: 'Edit', input: { file_path: '/home/u/projects/jigsaw/hooks/a.sh' } }, '/home/u/projects/jigsaw'), 'Edit(hooks/a.sh)')
  assert.equal(describeTool({ name: 'mcp__diagram-pane__show', input: {} }), 'show (MCP)')
  assert.equal(describeTool({ name: 'AskUserQuestion', input: { questions: [{ question: 'Which one?' }] } }), '? Which one?')
})

test('a Monitor is armed by its result and collects events once each', () => {
  const t = feed(babysit)
  const m = t.monitors.b5sky
  assert.equal(m.description, 'PR #1 pipeline')
  assert.equal(m.events.length, 1, 'the queued copy and the delivered copy are one event')
  assert.equal(m.events[0].tag, 'watch')
  assert.equal(m.events[0].line, '[watch] attached https://github.com/u/r/pull/1 -> main')
  addEntry(t, user(7, notification('b5sky', '[Monitor expired after 30m with 3 events delivered.]')))
  assert.equal(m.ended!.reason, 'expired')
})

test('the same event happening again counts again', () => {
  const t = feed([...babysit, user(8, notification('b5sky', '[error] TimeoutError')), user(9, notification('b5sky', '[error] TimeoutError'))])
  assert.equal(t.monitors.b5sky.events.length, 3)
})

test('parseNotification reads the task, summary and event lines', () => {
  const n = parseNotification(notification('abc', '[failed] lint\n[comment] @a: &quot;why&quot;'))!
  assert.equal(n.id, 'abc')
  assert.deepEqual(n.ids, ['abc'])
  assert.deepEqual(n.lines, ['[failed] lint', '[comment] @a: "why"'])
})

test('a waiting session needs you: permission, question or input', () => {
  const pending = feed([user(1, 'go'), assistant(2, [tool('t1', 'Bash', { command: 'rm -rf .next' })])])
  let a = classify({ session: session('waiting'), t: pending })
  assert.equal(a.state, 'needs')
  assert.equal(a.need, 'permission')
  assert.equal(a.cmd, 'Allow Bash(rm -rf .next)?')
  const asking = feed([user(1, 'go'), assistant(2, [tool('q', 'AskUserQuestion', { questions: [{ question: 'Replace btop?' }] })])])
  a = classify({ session: session('waiting'), t: asking })
  assert.equal(a.need, 'question')
  a = classify({ session: session('waiting', { waitingFor: 'dialog open' }), t: feed([user(1, 'go')]) })
  assert.equal(a.need, 'input')
  assert.equal(a.cmd, 'Waiting: dialog open')
})

test('a background subagent asking for permission is a permission prompt, not input', () => {
  const ended = feed([user(1, 'go'), assistant(2, [{ type: 'text', text: 'One agent still running.' }], { stop_reason: 'end_turn' })])
  const sub = feed([user(1, 'test the hub keys'), assistant(3, [tool('s1', 'Bash', { command: 'rm -f /tmp/x; echo ok' })])])
  const a = classify({ session: session('waiting', { waitingFor: 'permission prompt' }), t: ended, subs: [{ description: 'Test hub.ts key handling', t: sub }] })
  assert.equal(a.need, 'permission')
  assert.equal(a.cmd, 'Allow Bash(rm -f /tmp/x; echo ok)?')
  assert.equal(a.via, 'Test hub.ts key handling')
})

test('inside an Agent call, the subagent\'s tool is the prompt, not the Agent call', () => {
  const running = feed([user(1, 'go'), assistant(2, [tool('ag', 'Agent', { description: 'Fix lint' })])])
  const sub = feed([user(2, 'fix lint'), assistant(4, [tool('s1', 'Edit', { file_path: '/home/u/projects/jigsaw/a.js' })])])
  let a = classify({ session: session('waiting'), t: running, subs: [{ description: 'Fix lint', t: sub }] })
  assert.equal(a.cmd, 'Allow Edit(a.js)?')
  a = classify({ session: session('waiting'), t: running })
  assert.equal(a.cmd, 'Allow Agent(Fix lint)?')
  assert.equal(a.via, '')
})

test('a call still pending beside the one asking makes the prompt unclear: input, never another call’s permission', () => {
  const asking = feed([user(1, 'x'), assistant(3, [tool('s1', 'Bash', { command: 'git push --force' })])])
  const running = feed([user(1, 'y'), assistant(5, [tool('s2', 'Bash', { command: 'npm test' })])])
  const parent = feed([user(1, 'go'), assistant(2, [tool('a1', 'Agent', { description: 'Push' }), tool('a2', 'Agent', { description: 'Test' })])])
  const waiting = session('waiting', { waitingFor: 'permission prompt' })
  let a = classify({ session: waiting, t: parent, subs: [{ description: 'Push', t: asking }, { description: 'Test', t: running }] })
  assert.deepEqual([a.need, a.cmd, a.via], ['input', 'Waiting: permission prompt', ''])
  const own = feed([user(1, 'go'), assistant(5, [tool('t1', 'Bash', { command: 'git push' })])])
  a = classify({ session: waiting, t: own, subs: [{ description: 'bg', t: running }] })
  assert.equal(a.need, 'input')
  addEntry(running, user(6, [result('s2')]))
  a = classify({ session: waiting, t: own, subs: [{ description: 'bg', t: running }] })
  assert.deepEqual([a.need, a.cmd], ['permission', 'Allow Bash(git push)?'])
})

test('calls made together: the one left pending is the prompt, two are unclear', () => {
  const t = feed([user(1, 'go'), assistant(2, [tool('a', 'Bash', { command: 'rm -rf build' }), tool('b', 'Read', { file_path: '/x' })])])
  assert.equal(classify({ session: session('waiting'), t }).need, 'input', 'both pending: either could be asking')
  addEntry(t, user(3, [result('b')]))
  const a = classify({ session: session('waiting'), t })
  assert.deepEqual([a.need, a.cmd], ['permission', 'Allow Bash(rm -rf build)?'])
})

test('a call left pending by the last process neither asks nor makes the prompt unclear', () => {
  const dead = feed([user(1, 'x'), assistant(2, [tool('s1', 'Bash', { command: 'npm test' })])])
  const own = feed([user(5, 'go'), assistant(6, [tool('t1', 'Bash', { command: 'git push' })])])
  const restarted = session('waiting', { startedAt: at(4) })
  const a = classify({ session: restarted, t: own, subs: [{ description: 'old', t: dead }] })
  assert.deepEqual([a.need, a.cmd, a.via], ['permission', 'Allow Bash(git push)?', ''])
  assert.equal(classify({ session: restarted, t: feed([user(5, 'go')]), subs: [{ description: 'old', t: dead }] }).need, 'input')
})

test('busy is working, with the running tool', () => {
  const t = feed([user(1, 'go'), assistant(2, [tool('t1', 'Bash', { command: 'npm test' })])])
  const a = classify({ session: session('busy'), t })
  assert.equal(a.state, 'working')
  assert.equal(a.cmd, 'Bash(npm test)')
  assert.equal(a.since, at(2))
  assert.equal(classify({ session: session('busy'), t: feed([user(1, 'go')]) }).cmd, 'Thinking…')
})

const turnOver = (s: number) => ({ type: 'system', subtype: 'turn_duration', timestamp: ts(s), durationMs: 1000 })
const handedOver = [
  user(1, 'check the callers'),
  assistant(2, [tool('a1', 'Agent', { description: 'Check the callers', run_in_background: true })], { stop_reason: 'tool_use' }),
  user(3, [result('a1', 'Async agent launched')]),
  assistant(4, [{ type: 'text', text: 'Started.' }], { stop_reason: 'end_turn' }),
  turnOver(5),
]
const helperDone = '<task-notification>\n<task-id>a1</task-id>\n<status>completed</status>\n<summary>Agent "Check the callers" finished</summary>\n</task-notification>'
const helper = (...more: unknown[]) => ({ description: 'Check the callers', t: feed([user(3, 'Find every caller'), assistant(4, [tool('g1', 'Grep', { pattern: 'parse(' })], { stop_reason: 'tool_use' }), ...more]) })
const withHelper = (entries: unknown[], extra: Partial<Session> = {}, status = 'busy') => classify({ session: session(status, extra), t: feed(entries), subs: [helper()] })

test('an agent whose turn is over while a subagent works is free, and says who works', () => {
  const a = withHelper(handedOver)
  assert.deepEqual([a.state, a.isFree, a.cmd, a.since, a.stateSince], ['working', true, 'Subagents working', at(5), at(5)])
  assert.equal(withHelper(handedOver.slice(0, 4)).isFree, undefined, 'its turn may still go on')
  assert.equal(withHelper(handedOver, {}, 'idle').isFree, undefined)
  assert.equal(withHelper(handedOver, {}, 'waiting').isFree, undefined, 'a subagent that asks needs you')
  assert.equal(withHelper(handedOver, { statusUpdatedAt: at(60) }).isFree, true, 'still free once you answered what a subagent asked')
})

test('with no subagent at work, a turn that just ended or is about to start is the agent’s own', () => {
  const alone = (subs: { description: string; t: Transcript }[], extra: Partial<Session> = {}) => {
    const a = classify({ session: session('busy', extra), t: feed(handedOver), subs })
    return [a.isFree, a.cmd]
  }
  const OWN = [undefined, 'Thinking…']
  assert.deepEqual(alone([]), OWN)
  assert.deepEqual(alone([helper(user(5, '[Request interrupted by user]'))]), OWN, 'a subagent you stopped')
  assert.deepEqual(alone([helper()], { startedAt: at(30), statusUpdatedAt: at(30) }), OWN, 'a subagent that died with the process before this one')
})

test('an agent is free while its subagents only wait for their own background work', () => {
  const over = helper(assistant(5, [{ type: 'text', text: 'Waiting.' }], { stop_reason: 'end_turn' }))
  const resting = { ...over, pausedAt: at(6) }
  const free = (startedAt: number, subs: Subagent[] = [resting]) => classify({ session: session('busy', { startedAt }), t: feed(handedOver), subs }).isFree
  assert.equal(free(at(0)), true)
  assert.equal(free(at(0), [over]), undefined, 'it ended')
  assert.equal(free(at(30)), undefined, 'it waited in the process before this one')
})

test('whatever wakes an agent that waits for its subagents makes it busy itself, and nothing else does', () => {
  const after = (...more: unknown[]) => withHelper([...handedOver, ...more])
  const queued = { type: 'queue-operation', operation: 'enqueue', timestamp: ts(6), content: helperDone }
  const wakes: [string, unknown[]][] = [
    ['your message', [user(7, 'and the tests?')]],
    ['your message with an image', [user(7, [{ type: 'text', text: 'like this' }, { type: 'image' }])]],
    ['a subagent that ended', [queued, user(7, helperDone)]],
    ['a subagent that reports', [user(7, 'Another Claude session sent a message:', { isMeta: true })]],
    ['a skill you ran', [user(7, '<command-name>/review</command-name>'), user(7, [{ type: 'text', text: 'Review the change' }], { isMeta: true })]],
    ['a reply', [assistant(7, [{ type: 'text', text: 'On it.' }])]],
  ]
  for (const [what, entries] of wakes) {
    assert.deepEqual([after(...entries).isFree, after(...entries).stateSince], [undefined, at(7)], `${what}, with its time counted from then`)
    assert.equal(after(...entries, turnOver(9)).isFree, true, `${what}, once that turn ends`)
  }
  assert.equal(after(user(7, 'and the tests?'), assistant(8, [tool('t1', 'Bash', { command: 'npm test' })]), user(9, [result('t1')])).stateSince, at(7), 'one turn counts from its start')
  const passes: [string, unknown[]][] = [
    ['a notification still in the queue', [queued]],
    ['a notification kept for the record only', [user(7, helperDone, { queueTranscriptOnly: true })]],
    ['a command that asks Claude nothing', [user(7, '<command-name>/model</command-name>'), user(7, '<local-command-stdout>Set model</local-command-stdout>')]],
    ['a shell command of yours', [user(7, '<bash-input>git status</bash-input>'), user(7, '<bash-stdout>clean</bash-stdout>')]],
    ['a summary', [user(7, 'This session is being continued', { isCompactSummary: true })]],
    ['a line only the transcript shows', [user(7, 'Recorded', { isVisibleInTranscriptOnly: true })]],
  ]
  for (const [what, entries] of passes) assert.equal(after(...entries).isFree, true, what)
})

test('a turn you stop, or one the API fails, leaves the agent free while its subagents go on', () => {
  const going = [...handedOver, user(6, 'and the tests?'), assistant(7, [tool('t1', 'Bash', { command: 'npm test' })], { stop_reason: 'tool_use' })]
  const failed = (apiError: string) => ({ ...assistant(8, [{ type: 'text', text: 'API Error' }], { stop_reason: 'stop_sequence', model: '<synthetic>' }), isApiErrorMessage: true, apiError })
  const stoppedAt = [...going, user(8, [{ type: 'text', text: '[Request interrupted by user for tool use]' }])]
  assert.equal(withHelper(stoppedAt).isFree, true)
  assert.equal(withHelper([...stoppedAt, user(9, 'go on')]).isFree, undefined)
  assert.equal(withHelper([...going, failed('usage_limit_reached')]).isFree, true)
  assert.equal(withHelper([...going, failed('connection_failed')]).isFree, undefined, 'Claude Code is trying again itself')
})

test('the line that ends a turn is read from the transcript file', () => {
  const t = emptyTranscript()
  readLines(t, handedOver.map(e => JSON.stringify(e)).join('\n'))
  assert.equal(classify({ session: session('busy'), t, subs: [helper()] }).isFree, true)
})

test('a turn the API ended (a login expired) is done with the error as its reply, not quietly idle', () => {
  const error = { ...assistant(5, [{ type: 'text', text: 'API Error: Connection lost mid-response.' }], { stop_reason: 'stop_sequence', model: '<synthetic>' }), isApiErrorMessage: true }
  const a = classify({ session: session('idle'), t: feed([user(1, 'go'), error]) })
  assert.equal(a.state, 'done')
  assert.equal(a.cmd, 'API Error: Connection lost mid-response.')
})

test('a finished turn is done until you review it, then idle', () => {
  const t = feed([user(1, 'go'), assistant(5, [{ type: 'text', text: '**Done.** All `3` tests pass.' }], { stop_reason: 'end_turn' })])
  let a = classify({ session: session('idle'), t })
  assert.equal(a.state, 'done')
  assert.equal(a.cmd, 'Done. All 3 tests pass.')
  a = classify({ session: session('idle'), t, reviewedAt: at(6) })
  assert.equal(a.state, 'idle')
  addEntry(t, user(7, 'and another thing'))
  assert.equal(classify({ session: session('idle'), t }).state, 'idle')
})

test('with its changes to review, a finished turn is done until every file is viewed, however often it is opened', () => {
  const t = feed([user(1, 'go'), assistant(5, [{ type: 'text', text: 'Done.' }], { stop_reason: 'end_turn' })])
  const state = (reviewedAt: number, review: { left: number; at: number } | null) => classify({ session: session('idle'), t, reviewedAt, review })
  let a = state(at(6), { left: 2, at: 0 })
  assert.equal(a.state, 'done')
  assert.equal(a.toReview, 2)
  a = state(0, { left: 0, at: at(8) })
  assert.equal(a.state, 'idle')
  assert.equal(a.toReview, undefined)
  assert.equal(state(0, { left: 0, at: at(3) }).state, 'done')
  assert.equal(state(at(6), { left: 0, at: at(3) }).state, 'idle')
  assert.equal(state(at(6), { left: 0, at: 0 }).state, 'idle')
  assert.equal(state(at(6), null).state, 'idle')
})

test('a monitoring session sits in the strip, not the lanes', () => {
  const a = classify({ session: session('idle'), t: feed(babysit), alive: () => true, now: at(10) })
  assert.equal(a.monitor, true)
  assert.equal(a.monitors[0].state, 'watching')
  assert.equal(a.monitors[0].kind, 'pr-babysit')
  const l = lanes([a])
  assert.equal(l.done.length + l.idle.length + l.needs.length, 0)
  assert.equal(monitorsOf([a]).length, 1)
  assert.equal(counts([a]).watching, 1)
})

test('a logs chat or log watcher stays out of every lane and the counts, even when it needs you', () => {
  for (const status of ['waiting', 'busy', 'idle']) {
    const a = classify({ session: session(status), t: feed([user(1, 'hi')]), recorded: 'logs', now: at(10) })
    assert.equal(a.role, 'logs')
    const l = lanes([a])
    assert.equal(l.needs.length + l.working.length + l.done.length + l.idle.length, 0, status)
    const c = counts([a])
    assert.equal(c.needs + c.working + c.done + c.idle, 0, status)
  }
})

test('a task agent waiting on its tests with a Monitor keeps its lane, and its monitor shows in the strip', () => {
  const t = feed([
    user(1, 'fix the flaky test'),
    assistant(2, [tool('m1', 'Monitor', { command: 'until grep -q ^exit run.txt; do sleep 5; done', description: 'test run finishing' })]),
    user(3, [result('m1', 'Monitor started (task t9, expires in 30m unless the source ends first)')]),
    assistant(4, [{ type: 'text', text: 'Waiting for the tests.' }], { stop_reason: 'end_turn' }),
  ])
  const a = classify({ session: session('idle'), t, alive: () => true, now: at(10) })
  assert.equal(a.monitor, true)
  assert.equal(watches(a), false)
  assert.equal(lanes([a])[a.state].length, 1)
  assert.equal(monitorsOf([a]).length, 1)
})

test('a monitor needs action when its last event needs a person, but its agent stays out of Needs you', () => {
  const t = feed([...babysit, user(8, notification('b5sky', '[failed] lint on job 4/9'))])
  const a = classify({ session: session('idle'), t, alive: () => true, now: at(10) })
  assert.equal(a.monitors[0].state, 'action')
  assert.notEqual(a.state, 'needs')
  assert.equal(a.need, null)
  assert.equal(lanes([a]).needs.length, 0)
  assert.equal(monitorsOf([a])[0].state, 'action')
  const seen = classify({ session: session('idle'), t, alive: () => true, reviewedAt: at(9), now: at(10) })
  assert.equal(seen.monitors[0].state, 'watching')
  assert.notEqual(seen.state, 'needs')
})

test('a pipeline monitor waiting on a manual job leaves Needs you to its permission prompt', () => {
  const t = feed([...babysit, user(8, notification('b5sky', '[manual] deploy:staging is waiting id=812'))])
  const idle = classify({ session: session('idle'), t, alive: () => true, now: at(10) })
  assert.deepEqual([idle.monitors[0].state, idle.state === 'needs', lanes([idle]).needs.length], ['action', false, 0])
  const asking = feed([...babysit, user(8, notification('b5sky', '[manual] deploy:staging is waiting id=812')), assistant(9, [tool('t1', 'Bash', { command: 'gh pr view' })])])
  const waiting = classify({ session: session('waiting'), t: asking, alive: () => true, now: at(10) })
  assert.deepEqual([waiting.state, waiting.need, lanes([waiting]).needs.length], ['needs', 'permission', 1])
})

test('a logger’s crash, OOM, restart or BackOff is a crash event; its other status lines stay status', () => {
  const crashes = [
    '[status] api: exited, exit code 137 (OOM killed)',
    '[status] api: exited, exit code 1',
    '[status] api-7d9f-x2: CrashLoopBackOff',
    '[status] api-7d9f-x2: Error, OOMKilled',
    '[status] api-7d9f-x2: restarted (3 total)',
    '[status] api-7d9f-x2: ErrImagePull, ImagePullBackOff',
    '[status] api-7d9f-x2: CreateContainerConfigError',
  ]
  for (const line of crashes) assert.equal(eventTag(line), 'crash', line)
  const calm = [
    '[status] api: exited, exit code 0',
    '[status] api: container not found, waiting for it',
    '[status] api: container removed',
    '[status] pod added: error-reporter-7d9f-x2 (Pending)',
    '[status] pod gone: api-7d9f-x2',
    '[status] api-7d9f-x2: ContainerCreating',
    '[status] no pods match app=api in dev/default',
  ]
  for (const line of calm) assert.equal(eventTag(line), 'status', line)
  assert.equal(eventTag('[error] api: Traceback (most recent call last):'), 'error')
  assert.equal(eventTag('[watch] attached to api (since 2026-11-10T12:00:00Z)'), 'watch')

  const logger = [
    user(1, 'watch the api logs'),
    assistant(2, [tool('m1', 'Monitor', { command: 'python3 -u /s/watch_logs.py docker api 2>&1', description: 'api logs' })]),
    user(3, [result('m1', 'Monitor started (task lg1, expires in 30m unless the source ends first)')]),
    user(5, notification('lg1', '[status] api: exited, exit code 137 (OOM killed)')),
  ]
  const a = classify({ session: session('idle'), t: feed(logger), alive: () => true, now: at(10) })
  assert.deepEqual([a.monitors[0].kind, a.monitors[0].event!.tag, a.monitors[0].state], ['log-watcher', 'crash', 'action'])
  assert.notEqual(a.state, 'needs')
})

test('only an event that needs you raises a monitor', () => {
  const comment = feed([...babysit, user(8, notification('b5sky', '[comment] alice: rename this'))])
  assert.equal(classify({ session: session('idle'), t: comment, alive: () => true, now: at(10) }).monitors[0].state, 'watching')
  const stuck = feed([...babysit, user(8, notification('b5sky', '[stuck] build waiting for a runner'))])
  assert.equal(classify({ session: session('idle'), t: stuck, alive: () => true, now: at(10) }).monitors[0].state, 'action')
})

test('the line that came with a watcher’s end is its last event', () => {
  const closed =
    '<task-notification>\n<task-id>b5sky</task-id>\n<status>completed</status>\n<summary>Monitor "PR #1 pipeline" stream ended</summary>\n<event>[closed] https://github.com/o/r/pull/1</event>\n</task-notification>'
  const a = classify({ session: session('idle'), t: feed([...babysit, user(9, closed)]), now: at(10) })
  assert.equal(a.monitors[0].state, 'ended')
  assert.deepEqual([a.monitors[0].event?.tag, a.monitors[0].event?.line], ['closed', '[closed] https://github.com/o/r/pull/1'])
})

test('a monitor whose command is gone is stale; an expired one ends', () => {
  let a = classify({ session: session('idle'), t: feed(babysit), alive: () => false, now: at(10) })
  assert.equal(a.monitors[0].state, 'stale')
  assert.match(a.monitors[0].command, /watch_pr\.py/, 'the hub finds its process by its command')
  const exited = '<task-notification>\n<task-id>b5sky</task-id>\n<status>failed</status>\n<summary>Monitor "PR #1 pipeline" exited with code 143</summary>\n</task-notification>'
  a = classify({ session: session('idle'), t: feed([...babysit, user(9, exited)]), now: at(10) })
  assert.equal(a.monitors[0].state, 'ended', 'a monitor the hub stopped ends')
  const t = feed([...babysit, user(9, notification('b5sky', '[Monitor expired after 30m]'))])
  a = classify({ session: session('idle'), t, alive: () => false, now: at(10) })
  assert.equal(a.monitors[0].state, 'ended')
  assert.equal(a.monitor, false)
  a = classify({ session: session('idle'), t, now: at(9) + 4 * 60 * 1000 })
  assert.equal(a.monitors.length, 1, 'an ended monitor stays a while, so you see it went')
  a = classify({ session: session('idle'), t, now: at(9) + 6 * 60 * 1000 })
  assert.equal(a.monitors.length, 0, 'and leaves after five minutes')
})

test('a stopped monitor leaves at once: by the hub, or by TaskStop', () => {
  let a = classify({ session: session('idle'), t: feed(babysit), alive: () => true, stopped: new Set(['b5sky']), now: at(10) })
  assert.equal(a.monitors.length, 0, 'the hub stopped it, before or after its exit is reported')
  assert.equal(a.monitor, false)
  const t = feed([...babysit, assistant(8, [tool('s1', 'TaskStop', { task_id: 'b5sky' })])])
  a = classify({ session: session('idle'), t, now: at(10) })
  assert.equal(a.monitors.length, 0)
})

test('a watch says how it ended, also once its monitor left the list', () => {
  const [, ...armed] = babysit
  const watcher = [user(1, '/dominus:pr-babysit https://github.com/u/r/pull/1'), ...armed]
  const lastOf = (...more: unknown[]) => classify({ session: session('idle'), t: feed([...watcher, ...more]), now: at(10) }).lastWatch?.reason
  assert.equal(lastOf(), undefined)
  assert.equal(lastOf(assistant(8, [tool('s1', 'TaskStop', { task_id: 'b5sky' })])), 'stopped')
  assert.equal(lastOf(user(8, notification('b5sky', '[Monitor expired after 30m with 3 events delivered.]'))), 'expired')
})

test('a watcher keeps the prompt that names what it watches, whatever it is told later', () => {
  const said = [user(1, '/dominus:pr-babysit gh ci@main'), user(5, 'The computer restarted, arm it again')]
  assert.equal(classify({ session: session('idle'), t: feed(said) }).prompt, '/dominus:pr-babysit gh ci@main')
  assert.equal(classify({ session: session('idle'), t: feed([user(1, 'Fix the login'), user(5, 'Now the logout')]) }).prompt, 'Now the logout')
})

test('an agent carries its last message, whoever sent it, and a recap only until the next message', () => {
  const recap = (s: number, content: string) => ({ type: 'system', subtype: 'away_summary', content, timestamp: ts(s) })
  const t = feed([user(1, 'fix the\nlogin bug'), assistant(2, [{ type: 'text', text: '## Fixed\n- the **cookie** path' }], { stop_reason: 'end_turn' })])
  let a = classify({ session: session('idle'), t })
  assert.deepEqual(a.last, { who: 'agent', text: 'Fixed the cookie path' })
  assert.equal(a.recap, undefined)
  addEntry(t, recap(3, 'I fixed the login bug. (turn off recaps in /config)'))
  a = classify({ session: session('idle'), t })
  assert.equal(a.recap, 'I fixed the login bug.')
  addEntry(t, user(4, 'x'.repeat(400)))
  a = classify({ session: session('busy'), t })
  assert.equal(a.last?.who, 'you')
  assert.equal(Array.from(a.last?.text ?? '').length, 280)
  assert.equal(a.recap, undefined)
})

test('the last message can be read whole, with its lines and Markdown, and a prompt without what Dominus put before it', () => {
  const long = `## Fixed\n\n${'- the **cookie** path\n'.repeat(40)}`.trim()
  const t = feed([user(1, 'fix it'), assistant(2, [{ type: 'text', text: long }], { stop_reason: 'end_turn' })])
  assert.deepEqual(lastSaid(t), { who: 'agent', text: long })
  addEntry(t, user(3, 'From the hub: work in a worktree.\n\nThe task:\nNow the\nlogout'))
  assert.deepEqual(lastSaid(t), { who: 'you', text: 'Now the\nlogout' })
  assert.equal(lastSaid(emptyTranscript()), null)
})

test('an agent shows the role it was started for, through renames and later prompts, and none without one', () => {
  const later = [user(1, '/dominus:review https://x/pull/1'), user(5, 'look again')]
  assert.equal(classify({ session: session('idle', { name: 'renamed', nameSource: 'user' }), t: feed(later) }).role, 'reviewer')
  assert.equal(classify({ session: session('idle'), t: feed([user(1, 'tidy the docs')]), recorded: 'todo' }).role, 'todo')
  assert.equal(classify({ session: session('idle'), t: feed([user(1, 'fix the page')]) }).role, undefined)
})

test('a monitor armed before its session\'s process started ended with the last one', () => {
  const resumed = session('idle', { startedAt: at(20), statusUpdatedAt: at(20) })
  let a = classify({ session: resumed, t: feed(babysit), alive: () => true, now: at(30) })
  assert.equal(a.monitors[0].state, 'ended', 'even when its command line happens to still match')
  assert.equal(a.monitors[0].ended!.reason, 'restarted')
  a = classify({ session: resumed, t: feed(babysit), now: at(20) + 6 * 60 * 1000 })
  assert.equal(a.monitors.length, 0)
})

test('a notification for several tasks ends each of them', () => {
  const t = feed([
    ...babysit,
    assistant(7, [tool('m2', 'Monitor', { command: 'tail -f a.log', description: 'a.log errors' })]),
    user(8, [result('m2', 'Monitor started (task c7, expires in 30m)')]),
    user(9, '<task-notification>\n<task-id>b5sky</task-id>\n<task-id>c7</task-id>\n<task-id>__orphan_summary__:shell</task-id>\n<status>stopped</status>\n<summary>2 background shell command tasks didn\'t finish before the previous session ended.</summary>\n</task-notification>'),
  ])
  assert.ok(t.monitors.b5sky.ended)
  assert.ok(t.monitors.c7.ended)
})

test('a re-armed monitor shows once', () => {
  const t = feed([
    ...babysit,
    user(9, notification('b5sky', '[Monitor expired after 30m]')),
    assistant(10, [tool('m2', 'Monitor', { command: 'python3 -u /s/watch_pr.py x', description: 'PR #1 pipeline' })]),
    user(11, [result('m2', 'Monitor started (task c7, expires in 30m)')]),
  ])
  const a = classify({ session: session('idle'), t, alive: () => true, now: at(12) })
  assert.equal(a.monitors.length, 1)
  assert.equal(a.monitors[0].task, 'c7')
})

test('a re-armed monitor keeps the events of its earlier runs, even ones that ended hours before', () => {
  const later = 3 * 3600
  const t = feed([
    ...babysit,
    user(7, notification('b5sky', '[push] head moved to 9c1e2ab')),
    user(9, notification('b5sky', '[Monitor expired after 30m]')),
    assistant(later, [tool('m2', 'Monitor', { command: 'python3 -u /s/watch_pr.py x', description: 'PR #1 pipeline' })]),
    user(later + 1, [result('m2', 'Monitor started (task c7, expires in 30m)')]),
    user(later + 2, notification('c7', '[push] head moved to 43f34f4')),
  ])
  const [m] = classify({ session: session('idle'), t, alive: () => true, now: at(later + 3) }).monitors
  assert.equal(m.task, 'c7')
  assert.deepEqual(
    m.history.map(r => [r.task, r.ended?.reason ?? null, r.events.map(e => e.line)]),
    [
      ['b5sky', 'expired', ['[watch] attached https://github.com/u/r/pull/1 -> main', '[push] head moved to 9c1e2ab']],
      ['c7', null, ['[push] head moved to 43f34f4']],
    ],
  )
})

test('a monitor’s history holds the newest hub.maxEvents events across its runs', () => {
  const lines = (task: string, from: number, n: number) => Array.from({ length: n }, (_, i) => user(from + i, notification(task, `[stage] step ${from + i}`)))
  const t = feed([
    ...babysit,
    ...lines('b5sky', 10, 40),
    user(60, notification('b5sky', '[Monitor expired after 30m]')),
    assistant(61, [tool('m2', 'Monitor', { command: 'python3 -u /s/watch_pr.py x', description: 'PR #1 pipeline' })]),
    user(62, [result('m2', 'Monitor started (task c7, expires in 30m)')]),
    ...lines('c7', 70, 30),
  ])
  const [m] = classify({ session: session('idle'), t, alive: () => true, now: at(120) }).monitors
  assert.deepEqual(
    m.history.map(r => r.events.length),
    [20, 30],
  )
  assert.equal(m.history[0].events[0].line, '[stage] step 30')
})

test('an older monitor of the same name still running shows once the newer one is stopped or has ended', () => {
  const twice = [
    ...babysit,
    assistant(10, [tool('m2', 'Monitor', { command: 'python3 -u /s/watch_pr.py x', description: 'PR #1 pipeline' })]),
    user(11, [result('m2', 'Monitor started (task c7, expires in 30m)')]),
  ]
  const tasks = (t: Transcript, stopped = new Set<string>()) =>
    classify({ session: session('idle'), t, alive: () => true, stopped, now: at(20) }).monitors.map(m => [m.task, m.state])
  assert.deepEqual(tasks(feed(twice)), [['c7', 'watching']], 'the newer one stands for both')
  assert.deepEqual(tasks(feed(twice), new Set(['c7'])), [['b5sky', 'watching']], 'stopped from the hub')
  assert.deepEqual(tasks(feed([...twice, assistant(12, [tool('s1', 'TaskStop', { task_id: 'c7' })])])), [['b5sky', 'watching']], 'stopped by TaskStop')
  assert.deepEqual(tasks(feed([...twice, user(12, notification('c7', '[Monitor expired after 30m]'))])), [['b5sky', 'watching']], 'expired')
})

test('a monitor\'s process is the newest shell under its session running its command', () => {
  const cmd = `tail -f app.log | grep --line-buffered 'ERROR'`
  const evald = (c: string) => `/usr/bin/zsh -c source snap.sh && eval '${c.replaceAll("'", `'"'"'`)}' && pwd -P`
  const procs = [
    { pid: 10, ppid: 1, pgid: 10, start: 100, cmdline: evald(cmd) },
    { pid: 11, ppid: 1, pgid: 11, start: 200, cmdline: evald(cmd) },
    { pid: 12, ppid: 2, pgid: 12, start: 300, cmdline: evald(cmd) },
    { pid: 13, ppid: 1, pgid: 13, start: 400, cmdline: evald('while true; do sleep 60; done') },
    { pid: 14, ppid: 11, pgid: 11, start: 210, cmdline: 'tail -f app.log' },
    { pid: 15, ppid: 1, pgid: 15, start: 500, cmdline: evald(`pgrep -f "${cmd}"`) },
  ]
  assert.equal(monitorProcess(procs, 1, cmd)!.pid, 11)
  assert.equal(monitorProcess(procs, 2, cmd)!.pid, 12)
  assert.equal(monitorProcess(procs, 1, 'python3 watch.py'), null)
  assert.equal(monitorProcess(procs, 0, cmd), null)
  assert.equal(monitorProcess([{ pid: 20, ppid: 1, pgid: 20, start: 1, cmdline: `bash -c ${cmd}` }], 1, cmd)!.pid, 20)
})

test('a tab parked on a background job is one agent with it, shown in the tab', () => {
  const tab = session('busy', { sessionId: 'tab1', pid: 5, parkedJobId: 'job1', tmux: 'ghostty-1:@3.%4' })
  const job = session('idle', { sessionId: 'job1', pid: 6, kind: 'bg', jobId: 'job1' })
  const other = session('busy', { sessionId: 's9', pid: 7 })
  const out = pairParked([tab, job, other])
  assert.deepEqual(out.map(e => e.session.sessionId), ['job1', 's9'], 'the tab is not an agent of its own')
  assert.equal(out[0].viewer, tab, 'the job shows in the tab')
  assert.equal(out[1].viewer, null)
  const [alone] = pairParked([tab])
  assert.equal(alone.session.sessionId, 'tab1', 'a tab whose job is gone stays')
  assert.equal(alone.session.status, 'idle', 'not stuck at the status it parked with')
})

test('worktree sessions know their repo and worktree', () => {
  assert.deepEqual(repoOf('/p/gizmo/.claude/worktrees/comments'), { repo: REPO_NAME, worktree: 'comments' })
  const a = classify({ session: session('idle', { cwd: '/p/gizmo/.claude/worktrees/comments' }), t: emptyTranscript() })
  assert.equal(a.repo, REPO_NAME)
  assert.equal(a.worktree, 'comments')
  assert.equal(a.title, 'New session')
})

test('an agent is named by /rename, then --name, then Claude\'s title, then its first prompt', () => {
  const name = (entries: unknown[], extra?: Partial<Session>) => classify({ session: session('idle', extra), t: feed(entries) }).title
  const ai = { type: 'ai-title', aiTitle: 'Weather map app' }
  const agent = { type: 'agent-name', agentName: 'gizmo-components' }
  const custom = { type: 'custom-title', customTitle: 'Sprite exporter' }
  assert.equal(name([user(1, 'make the sprites export\nand more')]), 'make the sprites export')
  assert.equal(name([user(1, 'go'), ai]), 'Weather map app')
  assert.equal(name([user(1, 'go'), ai], { name: 'jigsaw-12', nameSource: 'derived' }), 'Weather map app')
  assert.equal(name([user(1, 'go'), ai], { kind: 'bg', name: 'babysit #91', nameSource: 'peer' }), 'babysit #91')
  assert.equal(name([user(1, 'go and fix the sprites'), ai], { kind: 'bg', name: 'go and fix the sprites' }), 'Weather map app')
  assert.equal(name([user(1, 'go and fix the sprites')], { kind: 'bg', name: 'go and fix the sprites' }), 'go and fix the sprites')
  assert.equal(name([user(1, 'go'), ai, agent]), 'gizmo-components')
  assert.equal(name([user(1, 'go'), ai, agent, custom]), 'Sprite exporter')
})

test('Claude Code\'s later slug for an unnamed background session doesn\'t replace its title', () => {
  const name = (entries: unknown[], extra?: Partial<Session>) => classify({ session: session('idle', extra), t: feed(entries) }).title
  const ai = { type: 'ai-title', aiTitle: 'Show session name instead of worktree' }
  const slugAi = { type: 'ai-title', aiTitle: 'sandbox-cli-command-constraints' }
  const slugAgent = { type: 'agent-name', agentName: 'sandbox-cli-command-constraints' }
  const auto = { kind: 'bg', name: 'sandbox-cli-command-constraints', nameSource: 'auto' }
  assert.equal(name([user(1, 'go'), ai, slugAi, slugAgent], auto), 'Show session name instead of worktree')
  assert.equal(name([user(1, 'go'), ai, slugAi, slugAgent, slugAi, slugAgent, slugAi, slugAgent], auto), 'Show session name instead of worktree', 'written again on every turn')
  assert.equal(name([user(1, 'go'), slugAi, slugAgent], auto), 'sandbox-cli-command-constraints', 'with no title before it, the slug is the best there is')
  assert.equal(name([user(1, 'go'), ai, slugAi, slugAgent, { type: 'custom-title', customTitle: 'Names' }], auto), 'Names', '/rename still wins')
})

test('lanes: needs and idle oldest first, done newest first, working by title so cards hold still', () => {
  const mk = (id: string, state: AgentState, since: number, title = id) => ({ id, title, state, since, monitor: false, monitors: [], prompt: 'go' })
  const l = lanes([mk('a', 'needs', 5), mk('b', 'needs', 1), mk('c', 'working', 9, 'WEB-81 add'), mk('d', 'working', 1, 'WEB-9 fix'), mk('g', 'working', 5, 'context box'), mk('e', 'idle', 9), mk('f', 'idle', 2), mk('h', 'done', 1), mk('i', 'done', 7)])
  assert.deepEqual(l.needs.map(a => a.id), ['b', 'a'])
  assert.deepEqual(l.working.map(a => a.id), ['g', 'd', 'c'], 'case-insensitive, numbers in natural order, ignoring which ran a tool last')
  assert.deepEqual(l.done.map(a => a.id), ['i', 'h'])
  assert.deepEqual(l.idle.map(a => a.id), ['f', 'e'])
})

test('lanes: ties break by title, then id, so equal times never swap', () => {
  const mk = (id: string, title: string) => ({ id, title, state: 'idle' as AgentState, since: 3, monitor: false, monitors: [], prompt: 'go' })
  assert.deepEqual(lanes([mk('z', 'Beta'), mk('y', 'alpha'), mk('x', 'Beta')]).idle.map(a => a.id), ['y', 'x', 'z'])
})

test('lanes: a session started as a monitor stays out of Done and Idle once its watcher ended', () => {
  const mk = (id: string, state: AgentState, prompt: string) => ({ id, title: id, state, since: 1, monitor: false, monitors: [], prompt })
  const l = lanes([
    mk('pr', 'done', '/dominus:pr-babysit https://github.com/o/r/pull/1'),
    mk('pipe', 'idle', '/dominus:pr-babysit github.com/o/r@main'),
    mk('ask', 'needs', '/dominus:pr-babysit https://github.com/o/r/pull/2'),
    mk('task', 'done', 'fix the build'),
  ])
  assert.deepEqual([l.done.map(a => a.id), l.idle.map(a => a.id), l.needs.map(a => a.id)], [['task'], [], ['ask']])
})

test('lanes: a ticket draft writer shows only while it needs you, whatever skill it runs or is told later', () => {
  for (const spec of [{}, { skill: 'my-team:tickets' }, { revise: true }]) {
    const first = launch(launchSpec({ kind: 'draft', cwd: '/p/gizmo', id: 'dmabc123f00', lines: ['Board: AB'], ...spec })).argv.at(-1)!
    const said = feed([user(1, first), user(5, 'Make it shorter')])
    const inLane = (status: string) => lanes([classify({ session: session(status), t: said })])
    for (const status of ['busy', 'idle']) assert.deepEqual(Object.values(inLane(status)).flat(), [], `${first} ${status}`)
    assert.equal(inLane('waiting').needs.length, 1)
  }
  const mk = (id: string, state: AgentState, prompt: string) => ({ id, title: id, state, since: 1, monitor: false, monitors: [], prompt })
  const l = lanes([mk('stopped', 'idle', '/dominus:ticket-write write draft dmabc123f00'), mk('done', 'done', '/dominus:ticket-write revise draft dmabc123f00'), mk('task', 'idle', 'write draft docs for the API')])
  assert.deepEqual([l.idle.map(a => a.id), l.done.length], [['task'], 0])
})

test('launch: every task is a background agent, its options as claude --bg flags, with no --name so Claude titles it', () => {
  const p = launch(launchSpec({ kind: 'task', cwd: '/p/gizmo', prompt: "fix the user's page", model: 'sonnet', mode: 'default', effort: 'high' }))
  assert.deepEqual(p.argv, ['claude', '--bg', '--model', 'sonnet', '--effort', 'high', ...SYSTEM, '--settings', SHARED('new'), "fix the user's page"])
  assert.equal(p.name, 'fix-the-user-s-page', 'its name still names its worktree and log lines')
  const b = launch(launchSpec({ kind: 'task', cwd: '/p', prompt: 'write docs', mode: 'plan' }))
  assert.deepEqual(b.argv, ['claude', '--bg', '--permission-mode', 'plan', ...SYSTEM, '--settings', SHARED('new'), 'write docs'])
  const bw = launch(launchSpec({ kind: 'task', cwd: '/p', prompt: 'write docs', worktree: true }))
  assert.deepEqual(bw.argv.slice(0, 2), ['claude', '--bg'])
  assert.ok(!bw.argv.includes('--name'))
  assert.equal(bw.argv.at(-1), 'write docs')
  assert.match(systemOf(bw.argv), /\n\nBefore you change any file, make your own worktree with the EnterWorktree tool /)
  assert.match(systemOf(bw.argv), /starting with the ticket key/, 'a ticket names the worktree')
})

test('launch: images pasted into a task follow its prompt with their paths, and stay out of its name', () => {
  const images = [{ n: 1, path: '/s/images/agent/a.png' }]
  const p = launch(launchSpec({ kind: 'task', cwd: '/p', prompt: 'fix [Image #1] layout', images }))
  assert.equal(p.name, 'fix-layout')
  assert.equal(p.argv.at(-1), 'fix [Image #1] layout\n\nThe prompt has images attached: [Image #1] is /s/images/agent/a.png. Read each one with the Read tool before you start.')
  const odd = launch(launchSpec({ kind: 'task', cwd: '/p', prompt: 'go', images: [{ n: 'x' }] as never }))
  assert.equal(odd.argv.at(-1), 'go')
})

test('jobIdOf: the job claude --bg printed, or its attach hint, else nothing', () => {
  const out = 'backgrounded · 4bf9ec39\n  claude agents             list sessions\n  claude attach 4bf9ec39    open in this terminal\n'
  assert.equal(jobIdOf(out), '4bf9ec39')
  assert.equal(jobIdOf('\x1b[2mbackgrounded\x1b[0m · \x1b[1m4bf9ec39\x1b[0m'), '4bf9ec39', 'color codes around it')
  assert.equal(jobIdOf('started\n  claude attach 6633dea9    open in this terminal'), '6633dea9')
  assert.equal(jobIdOf('Workspace not trusted.'), '')
})

test('launch: PR babysitters and log watchers', () => {
  const pr = launch(launchSpec({ kind: 'monitor', skill: 'pr', cwd: '/p', target: ' https://github.com/jd/gizmo/pull/91 ' }))
  assert.deepEqual(pr.argv, ['claude', '--bg', '--name', 'monitor #91', ...SYSTEM, '--settings', monitorSettings(false, { DOMINUS_ROLE: 'monitor' }), '/dominus:pr-babysit https://github.com/jd/gizmo/pull/91'])
  const attached = launch(launchSpec({ kind: 'monitor', skill: 'pr', cwd: '/p', target: pullUrl(91), extra: 'until: merged;\n brief: be  quick ' }))
  assert.equal(attached.argv.at(-1), `/dominus:pr-babysit https://github.com/jd/gizmo/pull/91 until: merged; brief: be quick`)
  const shot = launch(launchSpec({ kind: 'monitor', skill: 'pr', cwd: '/p', target: pullUrl(91), extra: 'brief: like [Image #1]', images: [{ n: 1, path: '/i/a.png' }] }))
  assert.equal(shot.argv.at(-1), `/dominus:pr-babysit https://github.com/jd/gizmo/pull/91 brief: like [Image #1]\nThe prompt has images attached: [Image #1] is /i/a.png. Read each one with the Read tool before you start.`)
  const logs = launch(launchSpec({ kind: 'monitor', skill: 'logs', cwd: '/p', target: 'docker compose logs api' }))
  assert.equal(logs.argv.at(-1), `/dominus:log-watcher watch docker compose logs api`)
  assert.equal(launch(launchSpec({ kind: 'task', cwd: '/p', prompt: '-rf everything' })).argv.at(-1), ' -rf everything')
})

test('launch: what you typed is sent as typed, and a monitor’s goes last', () => {
  const two = launch(launchSpec({ kind: 'task', cwd: '/p', prompt: '  fix the page\r\n\n  and the footer \n', worktree: true }))
  assert.equal(two.argv.at(-1), 'fix the page\n\n  and the footer')
  assert.equal(launch(launchSpec({ kind: 'task', cwd: '/p', prompt: '/dominus:review https://x/pull/1' })).argv.at(-1), '/dominus:review https://x/pull/1', 'a slash command stays the first thing in the prompt')
  const brief = launch(launchSpec({ kind: 'monitor', skill: 'pr', cwd: '/p', target: pullUrl(91), extra: 'Attach options: until merged or closed.', typed: { label: 'Brief:', text: ' flaky e2e,\nretry once ' } }))
  assert.equal(brief.argv.at(-1), `/dominus:pr-babysit https://github.com/jd/gizmo/pull/91 Attach options: until merged or closed.\n\nBrief:\nflaky e2e,\nretry once`)
  const none = launch(launchSpec({ kind: 'monitor', skill: 'pr', cwd: '/p', target: pullUrl(91), typed: { label: 'Brief:', text: '  ' } }))
  assert.equal(none.argv.at(-1), `/dominus:pr-babysit https://github.com/jd/gizmo/pull/91`, 'no brief, no paragraph')
})

test('the card’s prompt line skips the hub’s paragraph and its label, which older sessions start with', () => {
  assert.equal(promptLine('From the hub: Before anything else, make a worktree.\n\nMy prompt:\nfix the page\nand more'), 'fix the page')
  assert.equal(promptLine('fix the page\n\nMy prompt:\nnot this'), 'fix the page', 'a prompt you typed yourself is left alone')
  assert.equal(promptLine('From the hub: only hub text'), 'From the hub: only hub text')
  assert.equal(promptLine('/dominus:pr-babysit https://x/pull/1\n\nBrief:\nquick'), '/dominus:pr-babysit https://x/pull/1', 'a monitor is still known by its command')
  assert.equal(promptLine('The prompt has images attached: [Image #1] is /i/a.png. Read each one with the Read tool before you start.'), '[image]')
  assert.equal(promptLine('look at this\n\nThe prompt has images attached: [Image #1] is /i/a.png. Read each one with the Read tool before you start.'), 'look at this')
})

test('clean strips escape sequences from other people\'s text', () => {
  assert.equal(clean('ok\x1b]52;c;evil\x07 done\n'), 'ok ]52;c;evil  done ')
})

test('every agent the hub starts gets the general prompt once: tasks, hand-offs, ticket roles and monitors', () => {
  const specs: LaunchSpec[] = [
    launchSpec({ kind: 'task', cwd: '/p', prompt: 'go' }),
    launchSpec({ kind: 'task', cwd: '/p', prompt: 'go', agent: 'todo-handoff', worktree: true }),
    ...ROLES.map(role => launchSpec({ kind: 'ticket', cwd: '/p', url: 'https://x/browse/A-1', lines: ['Repo: /p'], role })),
    launchSpec({ kind: 'ticket', cwd: '/p', url: 'https://x/browse/A-1', lines: [], role: Role.Review, readOnly: true }),
    ...MONITORS.map(m => launchSpec({ kind: 'monitor', skill: m.id, cwd: '/p', target: 'https://x/pull/1' })),
  ]
  for (const spec of specs) {
    const { argv } = launch(spec)
    assert.equal(systemOf(argv).split(GENERAL).length, 2, `${spec.kind} ${JSON.stringify(spec)}`)
  }
})

test('a ticket session’s role and key are read back from its first prompt', () => {
  const facts = 'https://x/browse/A-1\nTicket: A-1 (jira)'
  assert.deepEqual(ticketSessionOf(`/my-own:qa ${facts}\nRole: reviewer\nRepo: /p`), { role: 'review', key: 'A-1' }, 'any skill')
  assert.deepEqual(ticketSessionOf(`/dominus:ticket-work ${facts}\nFrom the hub: x`), { role: 'work', key: 'A-1' }, 'started before the role was a fact')
  assert.deepEqual(ticketSessionOf('/dominus:check https://x/pull/1 --review-only --feedback\nRepo: /p'), { role: 'review' }, 'a PR review has no ticket')
  assert.deepEqual(ticketSessionOf(`${facts}\nRole: worker`), { role: 'work', key: 'A-1' }, 'the skill named in the rules, not the prompt')
  assert.equal(ticketSessionOf('fix the page, see /dominus:review'), null)
  assert.equal(ticketSessionOf('/dominus:pr-babysit https://x/pull/1'), null)
})

test('no agent runs in a sandbox, and only a read-only one is told so', () => {
  const settings = (argv: string[]) => JSON.parse(argv[argv.indexOf('--settings') + 1])
  const ticket: LaunchSpec = launchSpec({ kind: 'ticket', cwd: '/p', url: 'https://x/browse/A-1', lines: ['Repo: /p'] })
  const specs: LaunchSpec[] = [launchSpec({ kind: 'task', cwd: '/p', prompt: 'go' }), ticket, { ...ticket, readOnly: true }, launchSpec({ kind: 'monitor', skill: 'pr', cwd: '/p', target: 'https://x/pull/1' })]
  for (const spec of specs) assert.equal(settings(launch(spec).argv).sandbox, undefined, spec.kind)
  assert.equal(systemOf(launch(ticket).argv), systemPrompt([`${workSkillLine('dominus:work')} ${SKILL_ARGS}`, GENERAL]))
  assert.equal(systemOf(launch({ ...ticket, readOnly: true }).argv), systemPrompt([`${workSkillLine('dominus:work')} ${SKILL_ARGS}`, READ_ONLY, GENERAL]))
})

test('a start that names no coding agent is a type error', () => {
  // @ts-expect-error a spec must name its agent
  const spec: LaunchSpec = { kind: 'task', cwd: '/p', prompt: 'go' }
  // @ts-expect-error a plan must name its agent
  const plan: LaunchPlan = { cwd: '/p', argv: [], name: 'a' }
  assert.deepEqual(['coder' in spec, 'coder' in plan], [false, false])
})

test('only a read-only start on Antigravity is refused, since agy doesn’t follow the deny rules', () => {
  const refusals = [{ readOnly: true, coder: 'antigravity' }, { coder: 'antigravity' }, { readOnly: true, coder: 'claude' }] as const
  assert.deepEqual(refusals.map(spec => coderRefusal(spec) !== null), [true, false, false])
})

test('a ticket agent carries its role and key, and a PR review carries neither', () => {
  const settings = (argv: string[]) => JSON.parse(argv[argv.indexOf('--settings') + 1])
  const keyed = launch(launchSpec({ kind: 'ticket', key: 'A-1', role: 'review', scope: 'test', cwd: '/p', url: 'https://x/browse/A-1', lines: ['Repo: /p'] })).argv
  assert.equal(systemOf(keyed), systemPrompt([`${workSkillLine('dominus:check')} ${SKILL_ARGS}`, TICKET_CORE, ROLE_LINE.review, GENERAL]))
  assert.deepEqual([settings(keyed).env.DOMINUS_TICKET_ROLE, settings(keyed).env.DOMINUS_TICKET], ['review', 'A-1'])
  assert.equal(settings(launch(launchSpec({ kind: 'ticket', cwd: '/p', url: 'https://x/pull/1', lines: [] })).argv).env?.DOMINUS_TICKET_ROLE, undefined, 'a PR review is no ticket session')
})

const PLAN = launch(launchSpec({ kind: 'task', cwd: '/p', prompt: 'go' }))
const child = () => Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), unref: () => {} })

test('startBg collects what claude --bg says and its exit code', async () => {
  const c = child()
  const run = startBg(() => c as unknown as BgChild, '/bin/claude', PLAN)
  c.stdout.emit('data', 'job abc\n')
  c.emit('close', 0)
  assert.deepEqual(await run, { exit: 0, out: 'job abc\n' })
})

test('a spawn that throws, or a claude that fails to start, comes back as an error, once', async () => {
  const threw = await startBg(
    () => {
      throw new Error('spawn EAGAIN')
    },
    '/bin/claude',
    PLAN,
  )
  assert.equal(threw.error?.message, 'spawn EAGAIN')
  const c = child()
  const run = startBg(() => c as unknown as BgChild, '/bin/claude', PLAN)
  c.emit('error', new Error('spawn /bin/claude ENOENT'))
  c.emit('close', -2)
  const r = await run
  assert.equal(r.error?.message, 'spawn /bin/claude ENOENT')
  assert.equal(r.exit, null)
})

test('a claude --bg that never answers times out, rather than starting forever', async () => {
  const hold = setInterval(() => {}, 1000)
  const r = await startBg(() => child() as unknown as BgChild, '/bin/claude', PLAN, '/p', 10).finally(() => clearInterval(hold))
  assert.ok(r.error instanceof BgTimeout)
  assert.equal(r.exit, null)
})

test('short cuts by characters, so an emoji is never split into half a pair', async () => {
  const { short } = await import('./text.ts')
  assert.equal(short('😀😀😀', 2), '😀…')
  assert.equal(short('abc', 3), 'abc')
  assert.equal(short('abcd', 3), 'ab…')
})

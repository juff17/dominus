import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ApiReply } from '../core/api.ts'
import { callerPid, claudePid } from './caller.ts'
import { type Api, Unreachable } from './client.ts'
import { INSTRUCTIONS, type Reply, handle } from './server.ts'
import type { ToolContext } from './tool-kit.ts'
import { TOOLS, argsProblem, toolNamed } from './tools.ts'
import { pullUrl } from '../../tests/fixtures/names.ts'

type Call = { method: string; path: string; body: unknown }

function fakeApi(answers: Record<string, ApiReply | (() => ApiReply)> = {}): Api & { calls: Call[] } {
  const calls: Call[] = []
  return {
    calls,
    call: async (method, path, body) => {
      calls.push({ method, path, body })
      const a = answers[`${method} ${path}`]
      if (!a) return { status: 404, body: { type: 'not-found', title: 'No such route', status: 404 } }
      return typeof a === 'function' ? a() : a
    },
  }
}

const cx = (api: Api, now = () => 0): ToolContext => ({ api, sleep: async () => {}, now })
const rpc = (method: string, params?: unknown, id: number | string = 1) => JSON.stringify({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) })
const result = (r: Reply | null) => r?.result as { content: { text: string }[]; isError: boolean }
const callTool = async (api: Api, name: string, args: unknown, c = cx(api)) => result(await handle(rpc('tools/call', { name, arguments: args }), c))

test('initialize answers the protocol asked for when it knows it, else its newest, and says it has tools', async () => {
  const api = fakeApi()
  const r = (await handle(rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'claude-code', version: '1' } }), cx(api)))?.result as Record<string, unknown>
  assert.equal(r.protocolVersion, '2025-03-26')
  assert.deepEqual(r.capabilities, { tools: { listChanged: false } })
  assert.equal((r.serverInfo as { name: string }).name, 'dominus')
  const newer = (await handle(rpc('initialize', { protocolVersion: '2099-01-01' }), cx(api)))?.result as Record<string, unknown>
  assert.equal(newer.protocolVersion, '2025-06-18')
  assert.deepEqual((await handle(rpc('ping'), cx(api)))?.result, {})
})

test('the instructions fit in what Claude Code keeps, and name only tools there are', () => {
  assert.ok(INSTRUCTIONS.length <= 2048, `${INSTRUCTIONS.length} characters`)
  for (const name of INSTRUCTIONS.match(/\b[a-z]+(?:_[a-z]+)+\b/g) ?? []) assert.ok(toolNamed(name), name)
  for (const name of ['search_logs', 'service_status', 'use_environment', 'create_ticket_draft']) assert.ok(INSTRUCTIONS.includes(name), name)
})

test("tools/list is the allowlist: the spec's tools, each with an object schema", async () => {
  const r = (await handle(rpc('tools/list'), cx(fakeApi())))?.result as { tools: { name: string; inputSchema: { type: string }; annotations: { readOnlyHint: boolean } }[] }
  // prettier-ignore
  const spec = [
    'list_monitors', 'list_prs', 'list_pipelines', 'list_tickets', 'list_todos', 'get_settings', 'get_automations',
    'create_ticket_draft', 'get_ticket_draft', 'save_ticket_draft', 'ticket_fields',
    'propose_reply', 'propose_push', 'propose_open', 'propose_job', 'propose_move', 'propose_comment', 'list_posted_comments', 'propose_retract_comment', 'propose_jira', 'propose_notice',
    'list_my_proposals', 'get_proposal', 'wait_for_proposal', 'withdraw_proposal', 'approve_my_proposal', 'flag_review',
    'add_note', 'list_my_notes', 'dismiss_note', 'add_todo', 'edit_todo', 'finish_todo', 'use_environment',
    'search_logs', 'service_status', 'answer_comment', 'update_watch', 'report', 'update_report', 'list_reports',
  ]
  assert.deepEqual(r.tools.map(t => t.name).sort(), [...spec].sort())
  assert.equal(r.tools.length, TOOLS.length)
  for (const t of r.tools) assert.equal(t.inputSchema.type, 'object', t.name)
  assert.equal(r.tools.find(t => t.name === 'list_monitors')?.annotations.readOnlyHint, true)
  assert.equal(r.tools.find(t => t.name === 'propose_push')?.annotations.readOnlyHint, false)
})

test('ticket_fields reads the chosen board, or with a draft’s id the board that draft is filed on', async () => {
  const api = fakeApi()
  await callTool(api, 'ticket_fields', {})
  await callTool(api, 'ticket_fields', { id: 'd0mz3k1a2b3c4' })
  await callTool(api, 'ticket_fields', { id: 'd0mz3k1a2b3c4', fresh: true, all: true })
  assert.deepEqual(api.calls.map(c => c.path), ['/v1/tickets/fields', '/v1/tickets/fields?draftId=d0mz3k1a2b3c4', '/v1/tickets/fields?draftId=d0mz3k1a2b3c4&fresh=true&all=true'])
})

test('what it refuses: not JSON, not a request, a method it lacks; a notification gets no answer', async () => {
  const api = fakeApi()
  assert.equal((await handle('{oops', cx(api)))?.error?.code, -32700)
  assert.equal((await handle('[1,2]', cx(api)))?.error?.code, -32600)
  assert.equal((await handle(JSON.stringify({ id: 3, method: 'ping' }), cx(api)))?.error?.code, -32600)
  const unknown = await handle(rpc('resources/list', undefined, 'x'), cx(api))
  assert.deepEqual([unknown?.id, unknown?.error?.code], ['x', -32601])
  assert.equal(await handle(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }), cx(api)), null)
  assert.deepEqual((await handle(rpc('tools/call', { name: 'approve_proposal' }), cx(api)))?.error, { code: -32602, message: 'No tool is named approve_proposal' })
  assert.deepEqual(api.calls, [])
})

test("a tool's arguments are checked against its schema before dominusd is called", async () => {
  const api = fakeApi()
  for (const [args, said] of [
    [{}, /title is required/],
    [{ title: 't', message: 5 }, /message must be a string/],
    [{ title: 't', message: 'm', session: 's-other' }, /session is not one of/],
  ] as const) {
    const r = await callTool(api, 'add_note', args)
    assert.equal(r.isError, true)
    assert.match(r.content[0].text, said)
  }
  assert.match((await callTool(api, 'propose_comment', { comments: [{ prUrl: 'u', path: 'a', line: 1.5, body: 'b' }] })).content[0].text, /line must be an integer/)
  assert.match((await callTool(api, 'propose_comment', { comments: [{ prUrl: 'u', path: 'a', line: 1, body: 'b', side: 'left' }] })).content[0].text, /side must be one of new, old/)
  assert.match((await callTool(api, 'propose_comment', { prUrl: 'u', path: 'a', line: 1, body: 'b' })).content[0].text, /comments is required/)
  assert.deepEqual(api.calls, [])
  assert.equal(argsProblem(toolNamed('list_monitors')?.inputSchema ?? {}, {}), null)
})

test('each proposal kind goes to POST /v1/proposals with its kind and fields, the job ones as a job', async () => {
  const api = fakeApi({ 'POST /v1/proposals': { status: 201, body: { id: '1-reply-a', kind: 'reply', status: 'pending', policy: 'ask', title: 'Reply' } } })
  const pr = pullUrl(77)
  assert.equal((await callTool(api, 'propose_reply', { prUrl: pr, threadId: 'rc:1', body: 'Done.' })).isError, false)
  await callTool(api, 'propose_job', { kind: 'retry', prUrl: pr, jobId: '9', jobName: 'test:unit', reason: 'flaky' })
  await callTool(api, 'propose_job', { kind: 'manual', pipelineUrl: 'https://ci.example/7', jobId: '5', jobName: 'smoke' })
  await callTool(api, 'propose_job', { kind: 'deploy', prUrl: pr, jobId: 'run:4', jobName: 'prod', jobStage: 'deploy' })
  await callTool(api, 'propose_jira', { ticket: 'ENG-1', body: 'Tested.', images: ['/tmp/a.png'] })
  await callTool(api, 'propose_comment', { comments: [{ prUrl: pr, body: 'PASS 2/2', images: ['/tmp/a.png'] }] })
  await callTool(api, 'propose_reply', { prUrl: pr, threadId: 'rc:1', body: 'Fixed.', images: ['/tmp/a.png'], files: ['/tmp/run.log'] })
  await callTool(api, 'propose_comment', { comments: [{ prUrl: pr, path: 'a.ts', line: 3, body: 'Overlaps.', images: ['/tmp/a.png'], files: ['/tmp/run.log'] }] })
  await callTool(api, 'propose_open', { worktree: '/w', title: 'ENG-1: Fix it', body: 'What changed.', handoff: 'Retries stay at 7.' })
  await callTool(api, 'propose_push', { prUrl: pr, worktree: '/w', body: 'What it does now.' })
  await callTool(api, 'propose_retract_comment', { action: 'delete', prUrl: pr, commentId: 'rc:1', context: 'a.ts:3 checks it.' })
  await callTool(api, 'propose_retract_comment', { action: 'resolve', prUrl: pr, commentId: 'rc:1', body: 'Fixed since.', context: 'a.ts:3 checks it.' })
  assert.deepEqual(
    api.calls.map(c => c.body),
    [
      { kind: 'reply', prUrl: pr, threadId: 'rc:1', body: 'Done.' },
      { kind: 'retry', prUrl: pr, job: { id: '9', name: 'test:unit', stage: null }, reason: 'flaky' },
      { kind: 'manual', pipelineUrl: 'https://ci.example/7', job: { id: '5', name: 'smoke', stage: null } },
      { kind: 'deploy', prUrl: pr, job: { id: 'run:4', name: 'prod', stage: 'deploy' } },
      { kind: 'jira', ticket: 'ENG-1', body: 'Tested.', images: ['/tmp/a.png'] },
      { kind: 'general', prUrl: pr, body: 'PASS 2/2', images: ['/tmp/a.png'] },
      { kind: 'reply', prUrl: pr, threadId: 'rc:1', body: 'Fixed.', images: ['/tmp/a.png'], files: ['/tmp/run.log'] },
      { kind: 'comment', prUrl: pr, path: 'a.ts', line: 3, body: 'Overlaps.', images: ['/tmp/a.png'], files: ['/tmp/run.log'] },
      { kind: 'open', worktree: '/w', title: 'ENG-1: Fix it', body: 'What changed.', handoff: 'Retries stay at 7.' },
      { kind: 'push', prUrl: pr, worktree: '/w', body: 'What it does now.' },
      { kind: 'delete', prUrl: pr, commentId: 'rc:1', context: 'a.ts:3 checks it.' },
      { kind: 'resolve', prUrl: pr, commentId: 'rc:1', body: 'Fixed since.', context: 'a.ts:3 checks it.' },
    ],
  )
})

test('an answer comes as JSON without padding, because an agent pays for every space', async () => {
  const body = { todos: [{ id: 'a', title: 'Two  spaces stay' }] }
  const { content } = await callTool(fakeApi({ 'GET /v1/todos': { status: 200, body } }), 'list_todos', {})
  assert.equal(content[0]?.text, JSON.stringify(body))
})

test('propose_open gives every PR body the same headings in order, unless the repo has a template', () => {
  const said = toolNamed('propose_open')?.description ?? ''
  const headings = [...said.matchAll(/`## ([^`]+)`/g)].map(m => m[1])
  assert.deepEqual(headings, ['Why', 'What changed', 'Tradeoffs', 'Blast radius', 'Verification'], 'any agent, with or without a skill, learns the headings only from this tool')
  assert.match(said, /opens with one sentence that gives the result, above the first heading/)
  assert.match(said, /follows the repo's PR template when it has one/)
  assert.match(said, /Leave out Tradeoffs when it's empty, never the others/)
  assert.match(said, /left unfixed that isn't flagged with flag_review/, 'with review flags off, the body is where the user sees it')
})

test('opening a PR needs a handoff; a push may leave it out', () => {
  const open = toolNamed('propose_open')?.inputSchema ?? {}
  assert.equal(argsProblem(open, { worktree: '/w', title: 't', body: 'b' }), 'handoff is required')
  assert.equal(argsProblem(toolNamed('propose_push')?.inputSchema ?? {}, { prUrl: 'https://github.com/a/b/pull/1', worktree: '/w' }), null)
})

test("dominusd's problems come back as tool errors in words; a route it lacks yet says it needs a newer Dominus", async () => {
  const api = fakeApi({
    'POST /v1/notes': { status: 422, body: { type: 'invalid', title: 'title is at most 120 characters', status: 422, errors: [{ field: 'title', message: 'too long' }] } },
    'GET /v1/proposals/9-x': { status: 404, body: { type: 'not-found', title: 'That proposal is gone', status: 404 } },
  })
  const bad = await callTool(api, 'add_note', { title: 't', message: 'm' })
  assert.equal(bad.isError, true)
  assert.match(bad.content[0].text, /at most 120 characters \(422 invalid\)\ntitle: too long/)
  assert.match((await callTool(api, 'withdraw_proposal', { ids: ['9-x'] })).content[0].text, /9-x: not withdrawn: dominusd doesn't serve POST \/v1\/proposals\/\{proposalId\}\/withdraw yet/)
  assert.match((await callTool(api, 'get_proposal', { id: '9-x' })).content[0].text, /gone/)
})

test('paths name the thing acted on, escaped; finish_todo marks a list of one done; self-approve waits for the result', async () => {
  const api = fakeApi()
  await callTool(api, 'dismiss_note', { ids: ['17-42'] })
  await callTool(api, 'finish_todo', { ids: ['a1'] })
  await callTool(api, 'list_todos', { includeDone: false })
  await callTool(api, 'approve_my_proposal', { id: '1-push-x' })
  assert.deepEqual(
    api.calls.map(c => [c.method, c.path, c.body]),
    [
      ['DELETE', '/v1/notes/17-42', undefined],
      ['PATCH', '/v1/todos/a1', { isDone: true }],
      ['GET', '/v1/todos?done=false', undefined],
      ['POST', '/v1/proposals/1-push-x/self-approve?wait=true', undefined],
    ],
  )
})

test('finish_todo marks each id done through the one-todo route and answers one line per id, not the records', async () => {
  const record = { status: 200, body: { id: 'x', title: 'A long record', isDone: true, origin: { repo: 'r' } } }
  const api = fakeApi({
    'PATCH /v1/todos/a1': record,
    'PATCH /v1/todos/b2': record,
    'PATCH /v1/todos/zz': { status: 404, body: { type: 'not-found', title: 'That todo is gone', status: 404 } },
  })
  const r = await callTool(api, 'finish_todo', { ids: ['a1', 'zz', 'b2', 'a1', '../x'] })
  assert.equal(r.isError, false)
  assert.equal(r.content[0].text, ['a1: done', 'zz: not done: That todo is gone (404 not-found)', 'b2: done', '../x: not done: not a todo id; use the id list_todos gives'].join('\n'))
  assert.deepEqual(
    api.calls.map(c => [c.method, c.path, c.body]),
    ['a1', 'zz', 'b2'].map(id => ['PATCH', `/v1/todos/${id}`, { isDone: true }]),
  )
  const none = await callTool(api, 'finish_todo', { ids: ['zz'] })
  assert.equal(none.isError, true)
  assert.equal((await callTool(api, 'finish_todo', { ids: [] })).isError, true)
  assert.match((await callTool(api, 'finish_todo', { id: 'a1' })).content[0].text, /ids is required/)
})

test('finish_todo with dominusd unreachable says so for that id and the rest, keeping the ones already done', async () => {
  let n = 0
  const api: Api = {
    call: async () => {
      if (n++ === 0) return { status: 200, body: {} }
      throw new Unreachable('dominusd is not running')
    },
  }
  const r = await callTool(api, 'finish_todo', { ids: ['a1', 'b2', 'c3'] })
  assert.equal(r.isError, false)
  assert.equal(r.content[0].text, 'a1: done\nb2: not done: dominusd is not running\nc3: not done: dominusd is not running')
  assert.equal(n, 2)
})

test('propose_comment proposes each comment on its own, in order, one line each; a refused one says why and the rest still go', async () => {
  const pr = pullUrl(77)
  let n = 0
  const api = fakeApi({
    'POST /v1/proposals': () => {
      n++
      if (n === 2) return { status: 422, body: { type: 'invalid', title: 'That line is not in the diff', status: 422 } }
      return { status: 201, body: { id: `${n}-comment-a`, kind: 'comment', status: 'pending', policy: n === 3 ? 'agent' : 'ask', title: 'Comment', replaced: n === 3 ? '0-comment-z' : null } }
    },
  })
  const r = await callTool(api, 'propose_comment', {
    comments: [
      { prUrl: pr, path: 'src/a.ts', line: 3, body: 'One.', context: 'src/b.ts:4 calls it.' },
      { prUrl: pr, path: 'src/b.ts', body: 'No line.' },
      { prUrl: pr, path: 'src/c.ts', line: 9, side: 'old', body: 'Off the diff.' },
      'not a comment',
      { prUrl: pr, path: 'src/d.ts', line: 1, body: 'Four.' },
    ],
  })
  assert.equal(r.isError, false)
  assert.equal(
    r.content[0].text,
    [
      '1. src/a.ts:3: proposed 1-comment-a, policy ask',
      '2. src/b.ts: not proposed: line is required for a comment on a line; leave out path, line and side for one on the whole PR',
      '3. src/c.ts:9: not proposed: That line is not in the diff (422 invalid)',
      '4.: not proposed: a comment is an object',
      '5. src/d.ts:1: proposed 3-comment-a, policy agent, replacing 0-comment-z',
    ].join('\n'),
  )
  assert.deepEqual(
    api.calls.map(c => [c.method, c.path, c.body]),
    [
      ['POST', '/v1/proposals', { kind: 'comment', prUrl: pr, path: 'src/a.ts', line: 3, body: 'One.', context: 'src/b.ts:4 calls it.' }],
      ['POST', '/v1/proposals', { kind: 'comment', prUrl: pr, path: 'src/c.ts', line: 9, side: 'old', body: 'Off the diff.' }],
      ['POST', '/v1/proposals', { kind: 'comment', prUrl: pr, path: 'src/d.ts', line: 1, body: 'Four.' }],
    ],
  )
  const one = await callTool(fakeApi({ 'POST /v1/proposals': { status: 201, body: { id: '7-comment-b', policy: 'ask' } } }), 'propose_comment', { comments: [{ prUrl: pr, path: 'a', line: 1, body: 'b' }] })
  assert.deepEqual([one.isError, one.content[0].text], [false, '1. a:1: proposed 7-comment-b, policy ask'])
  const none = await callTool(api, 'propose_comment', { comments: [{ prUrl: pr, path: 'a', body: 'b' }] })
  assert.equal(none.isError, true)
  assert.equal((await callTool(api, 'propose_comment', { comments: [] })).isError, true)
  assert.equal(api.calls.length, 3)
})

test('propose_comment puts a comment with no path, line or side on the PR as a whole, and refuses one with only some of them', async () => {
  const pr = pullUrl(77)
  const api = fakeApi({ 'POST /v1/proposals': { status: 201, body: { id: '1-general-a', policy: 'ask' } } })
  const r = await callTool(api, 'propose_comment', {
    comments: [
      { prUrl: pr, body: 'No test covers this.', context: 'src/a.ts:3' },
      { prUrl: pr, line: 4, body: 'No path.' },
      { prUrl: pr, side: 'old', body: 'Only a side.' },
    ],
  })
  const refused = 'is required for a comment on a line; leave out path, line and side for one on the whole PR'
  assert.equal(r.content[0].text, ['1. whole PR: proposed 1-general-a, policy ask', `2.: not proposed: path ${refused}`, `3.: not proposed: path ${refused}`].join('\n'))
  assert.deepEqual(api.calls.map(c => c.body), [{ kind: 'general', prUrl: pr, body: 'No test covers this.', context: 'src/a.ts:3' }])
})

test('propose_job and propose_retract_comment refuse what would act as another kind, before dominusd is called', async () => {
  const api = fakeApi()
  const pr = pullUrl(77)
  const said = async (name: string, args: unknown) => (await callTool(api, name, args)).content[0].text
  assert.match(await said('propose_job', { prUrl: pr, jobId: '9', jobName: 'test' }), /kind is required/)
  assert.match(await said('propose_job', { kind: 'push', prUrl: pr, jobId: '9', jobName: 'test' }), /kind must be one of retry, manual, deploy/)
  assert.match(await said('propose_job', { kind: 'manual', prUrl: pr, jobId: '9', jobName: 'prod', reason: 'Tests passed.' }), /reason goes with retry only/)
  assert.match(await said('propose_job', { kind: 'deploy', prUrl: pr, jobId: '9', jobName: 'prod', reason: 'Tests passed.' }), /reason goes with retry only/)
  const comment = { prUrl: pr, commentId: 'rc:1', context: 'a.ts:3 checks it.' }
  assert.match(await said('propose_retract_comment', comment), /action is required/)
  assert.match(await said('propose_retract_comment', { ...comment, action: 'delete', body: 'Fixed since.' }), /body goes with resolve only/)
  assert.match(await said('propose_retract_comment', { ...comment, action: 'resolve' }), /body is required with resolve/)
  assert.deepEqual(api.calls, [])
})

test('propose_comment with dominusd unreachable says so for that comment and the rest, keeping the ones already proposed', async () => {
  let n = 0
  const api: Api = {
    call: async () => {
      if (n++ === 0) return { status: 201, body: { id: '1-comment-a', policy: 'ask' } }
      throw new Unreachable('dominusd is not running')
    },
  }
  const c = (line: number) => ({ prUrl: 'u', path: 'a', line, body: 'b' })
  const r = await callTool(api, 'propose_comment', { comments: [c(1), c(2), c(3)] })
  assert.equal(r.isError, false)
  assert.equal(r.content[0].text, '1. a:1: proposed 1-comment-a, policy ask\n2. a:2: not proposed: dominusd is not running\n3. a:3: not proposed: dominusd is not running')
  assert.equal(n, 2)
})

test('withdraw_proposal withdraws each id through the one-proposal route, reporting the ones it can not and still withdrawing the rest', async () => {
  const api = fakeApi({
    'POST /v1/proposals/1-comment-a/withdraw': { status: 204, body: null },
    'POST /v1/proposals/2-comment-b/withdraw': { status: 204, body: null },
    'POST /v1/proposals/3-push-c/withdraw': { status: 404, body: { type: 'not-found', title: 'That proposal is gone', status: 404 } },
    'POST /v1/proposals/4-reply-d/withdraw': { status: 403, body: { type: 'forbidden', title: "That proposal isn't yours", status: 403 } },
  })
  const r = await callTool(api, 'withdraw_proposal', { ids: ['1-comment-a', '3-push-c', '4-reply-d', '2-comment-b', '1-comment-a', 'a/b'] })
  assert.equal(r.isError, false)
  assert.equal(
    r.content[0].text,
    [
      '1-comment-a: withdrawn',
      '3-push-c: not withdrawn: That proposal is gone (404 not-found)',
      "4-reply-d: not withdrawn: That proposal isn't yours (403 forbidden)",
      '2-comment-b: withdrawn',
      'a/b: not withdrawn: not a proposal id; use the id list_my_proposals gives',
    ].join('\n'),
  )
  assert.deepEqual(
    api.calls.map(c => [c.method, c.path, c.body]),
    ['1-comment-a', '3-push-c', '4-reply-d', '2-comment-b'].map(id => ['POST', `/v1/proposals/${id}/withdraw`, undefined]),
  )
})

test('withdraw_proposal with one id is one withdraw, a hand-back too; with none withdrawn it is an error', async () => {
  const api = fakeApi({ 'POST /v1/proposals/5-push-handed/withdraw': { status: 204, body: null } })
  const one = await callTool(api, 'withdraw_proposal', { ids: ['5-push-handed'] })
  assert.deepEqual([one.isError, one.content[0].text], [false, '5-push-handed: withdrawn'])
  assert.deepEqual(api.calls.map(c => [c.method, c.path]), [['POST', '/v1/proposals/5-push-handed/withdraw']])
  assert.equal((await callTool(api, 'withdraw_proposal', { ids: ['9-gone'] })).isError, true)
  assert.equal((await callTool(api, 'withdraw_proposal', { ids: [] })).isError, true)
  assert.match((await callTool(api, 'withdraw_proposal', { id: '5-push-handed' })).content[0].text, /ids is required/)
})

test("list_my_notes gives the notes of the caller's snapshot by the ids dismiss_note takes, and nothing else of it", async () => {
  const api = fakeApi({
    'GET /v1/snapshot': { status: 200, body: { agents: [{ id: 's-a' }], notes: [{ file: '17-42', title: 'acme/api !412', message: 'Pipeline failed', url: 'https://ci.example/7', at: 5, session: 's-a', pane: '%4', agentId: 's-a' }] } },
    'DELETE /v1/notes/17-42': { status: 204, body: null },
  })
  const r = await callTool(api, 'list_my_notes', {})
  assert.deepEqual(JSON.parse(r.content[0].text), { notes: [{ id: '17-42', title: 'acme/api !412', message: 'Pipeline failed', url: 'https://ci.example/7', at: 5 }] })
  const gone = await callTool(api, 'dismiss_note', { ids: ['17-42', 'a/b'] })
  assert.deepEqual([gone.isError, gone.content[0].text], [false, '17-42: dismissed\na/b: not dismissed: not a note id; use the id list_my_notes gives'])
  assert.equal((await callTool(fakeApi(), 'list_my_notes', {})).isError, true)
})

test('the todo tools name their categories and types, and refuse others before asking; edit_todo sends only what was given', async () => {
  const add = TOOLS.find(t => t.name === 'add_todo')
  assert.ok(add)
  const { items } = (add.inputSchema.properties as { todos: { items: { properties: Record<string, { enum?: string[] }>; required: string[] } } }).todos
  assert.deepEqual([Object.keys(items.properties), items.required], [['title', 'category', 'type', 'note', 'folder'], ['title']])
  assert.deepEqual(items.properties.category.enum, ['bug', 'feature', 'follow-up', 'docs', 'question', 'other'])
  const api = fakeApi({ 'PATCH /v1/todos/a1': { status: 200, body: { id: 'a1' } } })
  await callTool(api, 'edit_todo', { id: 'a1', title: 'New', category: 'docs', type: 'chore', note: 'n' })
  await callTool(api, 'edit_todo', { id: 'a1', type: 'none' })
  assert.match((await callTool(api, 'edit_todo', { id: 'a1', category: 'fix' })).content[0].text, /category must be one of bug, feature/)
  assert.match((await callTool(api, 'edit_todo', { id: 'a1', folder: '/r' })).content[0].text, /folder is not one of this tool's arguments/)
  assert.deepEqual(api.calls.map(c => c.body), [{ title: 'New', category: 'docs', type: 'chore', note: 'n' }, { type: 'none' }])
})

test('add_todo adds each todo through the one add route and answers its id and repo in order, not the records', async () => {
  let n = 0
  const api = fakeApi({
    'POST /v1/todos': () => {
      const body = api.calls.at(-1)?.body as { title: string }
      if (!body.title) return { status: 422, body: { type: 'invalid', title: 'Not saved', status: 422, errors: [{ field: 'title', message: 'empty' }] } }
      n++
      return { status: 201, body: { id: `t${n}`, repo: n === 1 ? 'dominus' : 'none', title: 'A long record', origin: {} } }
    },
  })
  const r = await callTool(api, 'add_todo', {
    todos: [{ title: 'One', category: 'bug', folder: '/r', note: 'n' }, { title: 'Bad', category: 'nope' }, { title: '' }, 'x', { title: 'T', repo: 'r' }, { category: 'bug' }, { title: 'Two', type: 'chore' }],
  })
  assert.equal(r.isError, false)
  assert.equal(
    r.content[0].text,
    [
      '1: added t1 in dominus',
      '2: not added: category must be one of bug, feature, follow-up, docs, question, other',
      '3: not added: Not saved (422 invalid); title: empty',
      '4: not added: a todo is an object',
      "5: not added: repo is not one of this tool's arguments",
      '6: not added: title is required',
      '7: added t2 in none',
    ].join('\n'),
  )
  assert.deepEqual(
    api.calls.map(c => [c.method, c.path, c.body]),
    [
      ['POST', '/v1/todos', { title: 'One', category: 'bug', note: 'n', folder: '/r' }],
      ['POST', '/v1/todos', { title: '' }],
      ['POST', '/v1/todos', { title: 'Two', type: 'chore' }],
    ],
  )
  const one = await callTool(api, 'add_todo', { todos: [{ title: 'Alone' }] })
  assert.deepEqual([one.isError, one.content[0].text], [false, '1: added t3 in none'])
  assert.equal((await callTool(api, 'add_todo', { todos: [{ title: 'Bad', category: 'nope' }] })).isError, true)
  assert.equal((await callTool(api, 'add_todo', { todos: [] })).isError, true)
  assert.match((await callTool(api, 'add_todo', { title: 'Old shape' })).content[0].text, /todos is required/)
})

test('add_todo with dominusd unreachable says so for that todo and the rest, keeping the ones already added', async () => {
  let n = 0
  const api: Api = {
    call: async () => {
      if (n++ === 0) return { status: 201, body: { id: 'a1', repo: 'r' } }
      throw new Unreachable('dominusd is not running')
    },
  }
  const r = await callTool(api, 'add_todo', { todos: [{ title: 'A' }, { title: 'B' }, { title: 'C' }] })
  assert.equal(r.isError, false)
  assert.equal(r.content[0].text, '1: added a1 in r\n2: not added: dominusd is not running\n3: not added: dominusd is not running')
  assert.equal(n, 2)
})

test('wait_for_proposal polls until settled, says when it is gone, and gives up at its time', async () => {
  let n = 0
  const states = [{ status: 'pending' }, { status: 'pending', isRunning: true }, { status: 'done', isRunning: false, result: { isOk: true } }]
  const api = fakeApi({ 'GET /v1/proposals/1-a': () => ({ status: 200, body: states[Math.min(n++, 2)] }) })
  const done = await callTool(api, 'wait_for_proposal', { id: '1-a' })
  assert.equal(done.isError, false)
  assert.match(done.content[0].text, /"status":"done"/)
  assert.equal(api.calls.length, 3)

  const gone = await callTool(fakeApi(), 'wait_for_proposal', { id: '2-b' })
  assert.deepEqual([gone.isError, /is gone/.test(gone.content[0].text)], [true, true])

  let t = 0
  const slow = fakeApi({ 'GET /v1/proposals/3-c': { status: 200, body: { status: 'pending' } } })
  const c: ToolContext = { api: slow, sleep: async ms => void (t += ms), now: () => t }
  const late = await callTool(slow, 'wait_for_proposal', { id: '3-c', timeoutSeconds: 5 }, c)
  assert.match(late.content[0].text, /Still waiting for the user after 5 s/)
  assert.ok(slow.calls.length <= 3)
})

test('wait_for_proposal tells the outcome of one its watcher cleared first', async () => {
  const past = (outcome: string) => fakeApi({ 'GET /v1/approval-history?q=1-a&limit=1': { status: 200, body: { approvals: [{ id: '1-a', outcome, message: 'Pushed 2 commits', url: '' }], total: 1 } } })
  const done = await callTool(past('done'), 'wait_for_proposal', { id: '1-a' })
  assert.equal(done.isError, false)
  assert.match(done.content[0].text, /"status":"done"[\s\S]*Pushed 2 commits/)
  const failed = await callTool(past('failed'), 'wait_for_proposal', { id: '1-a' })
  assert.deepEqual([failed.isError, /is gone.*last try failed/.test(failed.content[0].text)], [true, true])
})

test('dominusd unreachable is a tool error, not a crash', async () => {
  const api: Api = {
    call: async () => {
      throw new Unreachable('dominusd is not running and could not be started')
    },
  }
  const r = await callTool(api, 'list_monitors', {})
  assert.deepEqual([r.isError, r.content[0].text], [true, 'dominusd is not running and could not be started'])
})

test("the caller is the nearest ancestor that runs a session, else the parent", () => {
  const parents: Record<number, number> = { 50: 40, 40: 30, 30: 1 }
  const look = (sessions: number[]) => ({ parentOf: (p: number) => parents[p] ?? 0, hasSession: (p: number) => sessions.includes(p) })
  assert.equal(callerPid(50, look([50])), 50)
  assert.equal(callerPid(50, look([30])), 30)
  assert.equal(callerPid(50, look([])), 50)
})

test('the header script looks past the shells Claude Code starts it through to the nearest program', () => {
  const parents: Record<number, number> = { 50: 40, 40: 30, 30: 1 }
  const look = (programs: Record<number, string>) => ({ parentOf: (p: number) => parents[p] ?? 0, programOf: (p: number) => programs[p] ?? '' })
  assert.equal(claudePid(50, look({ 50: 'sh', 40: 'claude', 30: 'claude' })), 40)
  assert.equal(claudePid(50, look({ 50: 'claude', 40: 'bash' })), 50)
  assert.equal(claudePid(50, look({ 50: 'sh', 40: 'bash', 30: 'zsh' })), 50)
})

test('create_ticket_draft posts what the session wrote, and needs a title and a body', async () => {
  const api = fakeApi({ 'POST /v1/tickets/session-drafts': { status: 201, body: { id: 'dabcdef123', version: 1, state: 'ready' } } })
  const written = { title: '[x] T', body: 'b', fields: { type: '1' }, repo: '/code/x', why: 'Assumed y' }
  const r = await callTool(api, 'create_ticket_draft', written)
  assert.equal(r.isError, false, r.content[0].text)
  assert.deepEqual(api.calls, [{ method: 'POST', path: '/v1/tickets/session-drafts', body: written }])
  assert.match((await callTool(api, 'create_ticket_draft', { title: 'T' })).content[0].text, /body is required/)
  assert.equal(api.calls.length, 1)
})

test('save_ticket_draft posts the version to its draft, with the id kept to one path part', async () => {
  const api = fakeApi({ 'POST /v1/tickets/drafts/dabcdef123/versions': { status: 201, body: { id: 'dabcdef123', version: 1, state: 'ready', openNotes: 0 } } })
  const r = await callTool(api, 'save_ticket_draft', { id: 'dabcdef123', version: 0, title: '[x] T', body: 'b', why: 'first draft' })
  assert.equal(r.isError, false)
  assert.deepEqual(api.calls[0].body, { version: 0, title: '[x] T', body: 'b', why: 'first draft' })
  const bad = await callTool(api, 'save_ticket_draft', { id: '../x', version: 0, title: 't', body: 'b' })
  assert.equal(bad.isError, true)
  assert.equal(api.calls[1].path, '/v1/tickets/drafts/..%2Fx/versions')
})

test('an argument a tool doesn’t have is refused even when every object has one by that name, and a list of strings holds only strings', () => {
  const schema = toolNamed('list_monitors')?.inputSchema ?? {}
  for (const name of ['constructor', 'toString', '__proto__']) assert.equal(argsProblem(schema, JSON.parse(`{"${name}":1}`)), `${name} is not one of this tool's arguments`)
  assert.equal(argsProblem(toolNamed('finish_todo')?.inputSchema ?? {}, { ids: ['a', {}] }), 'ids must hold only strings')
})

test('every tool that takes screenshots says when a video is right, so an agent that read no skill knows', () => {
  const withImages = TOOLS.map(t => ({ name: t.name, schema: JSON.stringify(t.inputSchema) })).filter(t => t.schema.includes('"images":'))
  assert.deepEqual(withImages.map(t => t.name).sort(), ['propose_comment', 'propose_jira', 'propose_open', 'propose_push', 'propose_reply'])
  for (const t of withImages) assert.ok(t.schema.includes('Screenshots are the default: give a video only for'), t.name)
})

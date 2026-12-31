import assert from 'node:assert/strict'
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'
import { images as imagesPrompt } from '../../core/prompts/shared.ts'
import { chatPage, feedOf, runningTools, subagentPage } from './feed.ts'

const CWD = '/work/api'
const at = '2026-12-30T10:00:00.000Z'
const user = (content: unknown, more = {}) => ({ type: 'user', timestamp: at, message: { role: 'user', content }, ...more })
const agent = (...content: object[]) => ({ type: 'assistant', timestamp: at, message: { role: 'assistant', model: 'claude-opus-5-5', content } })
const text = (s: string) => ({ type: 'text', text: s })
const use = (id: string, name: string, input: object) => ({ type: 'tool_use', id, name, input })
const result = (id: string, content: unknown, toolUseResult: unknown = undefined, isError = false) => user([{ type: 'tool_result', tool_use_id: id, content, is_error: isError }], { toolUseResult })

let made = 0
function talk(t: TestContext, ...first: object[]) {
  const dir = mkdtempSync(join(tmpdir(), 'chat-feed-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const a = { id: `s-${++made}`, cwd: CWD }
  const file = join(dir, 'projects', '-work-api', `${a.id}.jsonl`)
  mkdirSync(join(file, '..'), { recursive: true })
  const lines = (entries: object[]) => entries.map(e => `${JSON.stringify(e)}\n`).join('')
  writeFileSync(file, lines(first))
  return { a, dir, file, add: (...more: object[]) => appendFileSync(file, lines(more)), page: (since?: string) => chatPage(a, { since }, dir), older: (before: number) => chatPage(a, { before }, dir), running: () => runningTools(feedOf(a, dir)) }
}

const brief = (items: ReturnType<typeof chatPage>['items']) => items.map(i => (i.kind === 'tool' ? [i.kind, i.name, i.what, i.state, i.note] : [i.kind, i.text]))

test('messages, replies and tool calls in order, hidden entries left out', t => {
  const c = talk(t,
    user('Fix the parser'),
    user('a reminder', { isMeta: true }),
    agent(text('Looking.'), use('r1', 'Read', { file_path: `${CWD}/src/parse.js` })),
    result('r1', '1 x', { file: { numLines: 96 } }),
    { ...agent(text('from a subagent')), isSidechain: true },
    user('<system-reminder>quiet</system-reminder>'),
  )
  assert.deepEqual(brief(c.page().items), [['you', 'Fix the parser'], ['agent', 'Looking.'], ['tool', 'Read', 'src/parse.js', 'done', '96 lines']])
})

test('a skill shows as its command and what follows it', t => {
  const c = talk(t, user('<command-message>dominus:check</command-message>\n<command-name>/dominus:check</command-name>\n<command-args>ENG-1</command-args>'))
  const [item] = c.page().items
  assert.ok(item.kind === 'you')
  assert.deepEqual([item.command, item.text], ['/dominus:check', 'ENG-1'])
})

test('pasted images are counted, and the line that tells the agent about them is hidden', t => {
  const c = talk(t, user(`Look at this\n\n${imagesPrompt('[Image #1] is /tmp/a.png, [Image #2] is /tmp/b.png')}`))
  const [item] = c.page().items
  assert.ok(item.kind === 'you')
  assert.deepEqual([item.text, item.images], ['Look at this', 2])
})

test('an edit carries its patch, a command its last line, and a failed or denied one says so', t => {
  const c = talk(t,
    agent(use('e1', 'Edit', { file_path: 'a.js' }), use('b1', 'Bash', { command: 'npm test', description: 'Run the tests' }), use('b2', 'Bash', { command: 'rm x' })),
    result('e1', 'ok', { structuredPatch: [{ lines: [' a', '-b', '+c', '+d'] }] }),
    result('b1', 'one\n12 passed\n', {}, true),
    result('b2', 'The user doesn\'t want to proceed with this tool use.', 'User rejected tool use', true),
  )
  const [edit, bash, denied] = c.page().items
  assert.ok(edit.kind === 'tool' && bash.kind === 'tool' && denied.kind === 'tool')
  assert.deepEqual([edit.add, edit.del, edit.out], [2, 1, ' a\n-b\n+c\n+d'])
  assert.deepEqual([bash.state, bash.note, bash.about], ['failed', '12 passed', 'Run the tests'])
  assert.deepEqual([denied.state, denied.note, denied.out], ['failed', 'Denied', ''])
})

test('only what changed since comes back, a finished tool in its old place', t => {
  const c = talk(t, user('Go'), agent(use('b1', 'Bash', { command: 'ls' })))
  const first = c.page()
  assert.equal(first.isWhole, true)
  assert.deepEqual(c.page(first.version).items, [])
  c.add(result('b1', 'a.js'), agent(text('Done.')))
  const next = c.page(first.version)
  assert.equal(next.isWhole, false)
  assert.deepEqual(next.items.map(i => [i.n, i.kind]), [[1, 'tool'], [2, 'agent']])
})

test('a transcript that starts over is sent whole', t => {
  const c = talk(t, user('One'), agent(text('Two')))
  const { version } = c.page()
  writeFileSync(c.file, `${JSON.stringify(user('New'))}\n`)
  const now = c.page(version)
  assert.deepEqual([now.isWhole, brief(now.items)], [true, [['you', 'New']]])
})

test('a half-written line waits for its end', t => {
  const c = talk(t, user('One'))
  const { version } = c.page()
  const line = JSON.stringify(agent(text('Two')))
  appendFileSync(c.file, line.slice(0, 40))
  assert.deepEqual(c.page(version).items, [])
  appendFileSync(c.file, `${line.slice(40)}\n`)
  assert.deepEqual(brief(c.page(version).items), [['agent', 'Two']])
})

test('a long talk comes in pages', t => {
  const c = talk(t, ...Array.from({ length: 200 }, (_, i) => user(`m${i}`)))
  const last = c.page()
  assert.deepEqual([last.items.length, last.items[0].n, last.hasOlder], [80, 120, true])
  const older = c.older(40)
  assert.deepEqual([older.items.length, older.items[0].n, older.hasOlder], [40, 0, false])
})

test('a queued message waits, then joins the talk once', t => {
  const c = talk(t, user('Go'), { type: 'queue-operation', operation: 'enqueue', timestamp: at, content: 'Also this' }, { type: 'queue-operation', operation: 'enqueue', timestamp: at, content: '<task-notification><task-id>x</task-id></task-notification>' })
  assert.deepEqual(c.page().queued, [{ text: 'Also this', images: 0 }])
  c.add({ type: 'queue-operation', operation: 'remove', timestamp: at, content: 'Also this' }, { type: 'attachment', timestamp: at, attachment: { type: 'queued_command', prompt: 'Also this' } })
  const now = c.page()
  assert.deepEqual([now.queued, brief(now.items)], [[], [['you', 'Go'], ['you', 'Also this']]])
})

test('images sent with no text are counted, both in the queue and in the talk', t => {
  const content = imagesPrompt('[Image #1] is /tmp/a.png, [Image #2] is /tmp/b.png')
  const c = talk(t, user(content), { type: 'queue-operation', operation: 'enqueue', timestamp: at, content })
  const { items: [item], queued } = c.page()
  assert.ok(item.kind === 'you')
  assert.deepEqual([item.text, item.images, queued], ['', 2, [{ text: '', images: 2 }]])
})

test('a queued skill leaves the queue in its turn, though its row reads otherwise', t => {
  const c = talk(t, { type: 'queue-operation', operation: 'enqueue', timestamp: at, content: '<task-notification><task-id>x</task-id></task-notification>' }, { type: 'queue-operation', operation: 'enqueue', timestamp: at, content: '/dominus:check ENG-1' }, { type: 'queue-operation', operation: 'dequeue', timestamp: at })
  assert.deepEqual(c.page().queued, [{ text: '/dominus:check ENG-1', images: 0 }])
  c.add({ type: 'queue-operation', operation: 'dequeue', timestamp: at }, user('<command-name>/dominus:check</command-name><command-args>ENG-1</command-args>'))
  assert.deepEqual(c.page().queued, [])
})

test('a call that began runs before its row is written, and shows once', t => {
  const c = talk(t, user('Go'), { type: 'call-started', timestamp: at, toolUseId: 'b1', name: 'Bash', input: { command: 'sleep 60' } })
  assert.deepEqual([brief(c.page().running), c.running().map(x => x.id)], [[['tool', 'Bash', 'sleep 60', 'running', '']], ['b1']])
  c.add(agent(use('b1', 'Bash', { command: 'sleep 60' })))
  assert.deepEqual([c.page().running, c.page().items.length, c.running().length], [[], 2, 1])
  c.add(result('b1', 'ok'))
  assert.deepEqual(c.running(), [])
})

test('questions keep their options, and their answers once given', t => {
  const questions = [{ question: 'Which?', header: 'Pick', multiSelect: true, options: [{ label: 'A', description: 'a' }, { label: 'B', description: 'b' }] }]
  const c = talk(t, agent(use('q1', 'AskUserQuestion', { questions })))
  assert.deepEqual(c.running()[0].questions, [{ question: 'Which?', header: 'Pick', isMany: true, options: [{ label: 'A', description: 'a' }, { label: 'B', description: 'b' }] }])
  c.add(result('q1', 'Answered', { answers: { 'Which?': 'A, B' } }))
  const [item] = c.page().items
  assert.ok(item.kind === 'tool')
  assert.deepEqual(item.answers, ['A, B'])
})

test('Esc ends what ran, and is said', t => {
  const c = talk(t, agent(use('b1', 'Bash', { command: 'ls' })), user([text('[Request interrupted by user]')]))
  assert.deepEqual(brief(c.page().items), [['tool', 'Bash', 'ls', 'failed', ''], ['notice', 'Interrupted']])
  assert.deepEqual(c.running(), [])
})

test('no transcript yet is an empty talk', () => {
  assert.deepEqual(chatPage({ id: 's-none', cwd: CWD }, {}, '/nowhere').items, [])
})

const later = new Date('2026-12-30T10:05:00.000Z')
function helper(c: ReturnType<typeof talk>, id: string, meta: object, ...entries: object[]) {
  const dir = join(c.file.replace(/\.jsonl$/, ''), 'subagents')
  mkdirSync(dir, { recursive: true })
  const file = join(dir, `${id}.jsonl`)
  const write = (more: object, ...lines: object[]) => {
    appendFileSync(file, lines.map(e => `${JSON.stringify({ ...e, isSidechain: true })}\n`).join(''))
    utimesSync(file, later, later)
    writeFileSync(join(dir, `${id}.meta.json`), JSON.stringify({ agentType: 'Explore', spawnDepth: 1, ...meta, ...more }))
  }
  write({}, ...entries)
  return write
}
const agentsOf = (page: ReturnType<typeof chatPage>) => page.agents.map(x => [x.name, x.state, x.doing])
const starts = (id: string, description: string) => agent(use(id, 'Agent', { description, prompt: 'Look' }))
const isSent = (id: string) => result(id, 'Async agent launched', { isAsync: true })

test('a subagent shows what it does now, then the first line of its report, and only its own change is sent', t => {
  const c = talk(t, user('Fix it'), starts('a1', 'Check the callers'), isSent('a1'), agent(text('Meanwhile.')))
  assert.equal(c.page().agents.length, 0, 'it has no transcript yet')
  const write = helper(c, 'agent-1', { toolUseId: 'a1', description: 'Check the callers' }, user('Look'), agent(use('g', 'Grep', { pattern: 'parse' })))
  const first = c.page()
  assert.deepEqual(agentsOf(first), [['Check the callers', 'working', 'Grep parse']])
  assert.deepEqual(c.page(first.version).items, [])
  assert.equal(c.page(first.version).version, first.version)
  write({ finished: true }, result('g', '4 files'), agent(text('## Two callers\nBoth are safe.')))
  const next = c.page(first.version)
  assert.deepEqual(next.items.map(i => i.n), [1])
  const [x] = next.agents
  assert.deepEqual([x.state, x.doing, x.endedAt - x.startedAt], ['done', 'Two callers', 300_000])
})

const ended = (id: string, status: string, when = later) => user(`<task-notification><task-id>1</task-id><tool-use-id>${id}</tool-use-id><status>${status}</status><summary>Ended</summary></task-notification>`, { timestamp: when.toISOString() })

test('a subagent that failed, was stopped, was interrupted or outlived its agent’s process no longer works', t => {
  const c = talk(t, user('Go'), ...['a1', 'a2', 'a3', 'a4'].flatMap(id => [starts(id, id), isSent(id)]),
    ended('a1', 'failed'), ended('a2', 'killed'))
  for (const id of ['a1', 'a2', 'a4']) helper(c, `agent-${id}`, { toolUseId: id, description: id }, user('Look'))
  helper(c, 'agent-a3', { toolUseId: 'a3', description: 'a3', finished: true }, user('Look'), user([text('[Request interrupted by user]')]))
  const states = (startedAt?: number) => chatPage({ ...c.a, startedAt }, {}, c.dir).agents.map(x => x.state)
  assert.deepEqual(states(), ['failed', 'stopped', 'stopped', 'working'])
  assert.deepEqual(states(later.getTime() + 1), ['failed', 'stopped', 'stopped', 'stopped'])
})

test('a subagent that failed and then went on works again', t => {
  const c = talk(t, user('Go'), starts('a1', 'again'), isSent('a1'), ended('a1', 'failed', new Date(later.getTime() - 60_000)))
  helper(c, 'agent-1', { toolUseId: 'a1', description: 'again' }, user('Look'), agent(use('g', 'Grep', { pattern: 'x' })))
  assert.deepEqual(agentsOf(c.page()), [['again', 'working', 'Grep x']])
})

test('agents done before your last message leave the list, and one still working stays', t => {
  const c = talk(t, user('Go'), starts('a1', 'old'), isSent('a1'), starts('a2', 'slow'), isSent('a2'), user('And this'), starts('a3', 'new'), isSent('a3'))
  helper(c, 'agent-1', { toolUseId: 'a1', description: 'old', finished: true }, user('Look'))
  helper(c, 'agent-2', { toolUseId: 'a2', description: 'slow' }, user('Look'))
  helper(c, 'agent-3', { toolUseId: 'a3', description: 'new', finished: true }, user('Look'))
  assert.deepEqual(c.page().agents.map(x => x.name), ['slow', 'new'])
})

test('a subagent’s own conversation, with the one it started, and none for an id it doesn’t have', t => {
  const c = talk(t, user('Go'), starts('a1', 'outer'), isSent('a1'))
  helper(c, 'agent-1', { toolUseId: 'a1', description: 'outer' }, user('Look around'), agent(text('Looking.')), starts('b1', 'inner'), isSent('b1'))
  helper(c, 'agent-2', { toolUseId: 'b1', description: 'inner', spawnDepth: 2 }, user('Deeper'))
  const page = subagentPage(c.a, 'agent-1', {}, c.dir)
  assert.ok(page)
  assert.deepEqual(brief(page.items).slice(0, 2), [['you', 'Look around'], ['agent', 'Looking.']])
  assert.deepEqual(agentsOf(page), [['inner', 'working', '']])
  assert.deepEqual(c.page().agents.map(x => x.name), ['outer'])
  assert.equal(subagentPage(c.a, '../../secrets', {}, c.dir), null)
})

test('a report handed back with a tool call shows as what the subagent said', t => {
  const c = talk(t, user('Go'), starts('a1', 'outer'), isSent('a1'))
  helper(c, 'agent-1', { toolUseId: 'a1', description: 'outer', finished: true }, user('Look'), agent(use('h', 'SubagentHandback', { message: '**Verdict:** safe.\n\nMore.' })), result('h', 'Report delivered to your caller.'))
  assert.deepEqual(agentsOf(c.page()), [['outer', 'done', 'Verdict: safe.']])
  assert.deepEqual(brief(subagentPage(c.a, 'agent-1', {}, c.dir)?.items ?? []), [['you', 'Look'], ['agent', '**Verdict:** safe.\n\nMore.']])
})

test('task calls make the list and never show in the talk, and one that failed changes nothing', t => {
  const c = talk(t, user('Go'),
    agent(use('t1', 'TaskCreate', { subject: 'Fix the loop' })), result('t1', 'ok', { task: { id: '1' } }),
    agent(use('t2', 'TaskUpdate', { taskId: '1', status: 'in_progress' })), result('t2', 'ok', { success: true }),
    agent(use('t3', 'TaskUpdate', { taskId: '1', status: 'completed' })), result('t3', 'no', 'Error', true))
  const first = c.page()
  assert.deepEqual([brief(first.items), first.tasks], [[['you', 'Go']], [{ id: '1', text: 'Fix the loop', state: 'doing' }]])
  c.add(agent(use('t4', 'TaskUpdate', { taskId: '1', status: 'completed' })), result('t4', 'ok', { success: true }))
  const next = c.page(first.version)
  assert.notEqual(next.version, first.version)
  assert.deepEqual([next.items, next.tasks.map(x => x.state)], [[], ['done']])
})

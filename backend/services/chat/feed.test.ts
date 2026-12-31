import assert from 'node:assert/strict'
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'
import { images as imagesPrompt } from '../../core/prompts/shared.ts'
import { chatPage, feedOf, runningTools } from './feed.ts'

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
  return { a, file, add: (...more: object[]) => appendFileSync(file, lines(more)), page: (since?: string) => chatPage(a, { since }, dir), older: (before: number) => chatPage(a, { before }, dir), running: () => runningTools(feedOf(a, dir)) }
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

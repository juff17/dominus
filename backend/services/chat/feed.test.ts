import assert from 'node:assert/strict'
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, truncateSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'
import { images as imagesPrompt } from '../../core/prompts/shared.ts'
import { openFeeds } from './feed.ts'
import { hearLines, newFeed } from './hear.ts'
import type { ChatItem, Subagent } from './items.ts'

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
  let settled = () => {}
  const isSettled = new Promise<void>(done => (settled = done))
  const feeds = openFeeds({ claudeDir: dir, settled: id => void (id === a.id && settled()) })
  return { a, dir, file, isSettled, add: (...more: object[]) => appendFileSync(file, lines(more)), page: (since?: string) => feeds.page(a, { since }), older: (before: number) => feeds.page(a, { before }), running: () => feeds.running(a), unanswered: () => feeds.unanswered(a), unsend: (n: number) => feeds.unsend(a, n), subagent: (id: string, before?: number) => feeds.subagent(a, id, { before }) }
}

const words = (items: readonly ChatItem[]) => items.map(i => (i.kind === 'tool' ? i.what : i.text))
const brief = (items: readonly ChatItem[]) => items.map(i => (i.kind === 'tool' ? [i.kind, i.name, i.what, i.state, i.note] : [i.kind, i.text]))

test('messages, replies and tool calls in order, hidden entries left out', async t => {
  const c = talk(t,
    user('Fix the parser'),
    user('a reminder', { isMeta: true }),
    agent(text('Looking.'), use('r1', 'Read', { file_path: `${CWD}/src/parse.js` })),
    result('r1', '1 x', { file: { numLines: 96 } }),
    { ...agent(text('from a subagent')), isSidechain: true },
    user('<system-reminder>quiet</system-reminder>'),
  )
  assert.deepEqual(brief((await c.page()).items), [['you', 'Fix the parser'], ['agent', 'Looking.'], ['tool', 'Read', 'src/parse.js', 'done', '96 lines']])
})

test('a skill shows as its command and what follows it', async t => {
  const c = talk(t, user('<command-message>dominus:check</command-message>\n<command-name>/dominus:check</command-name>\n<command-args>ENG-1</command-args>'))
  const [item] = (await c.page()).items
  assert.ok(item.kind === 'you')
  assert.deepEqual([item.command, item.text], ['/dominus:check', 'ENG-1'])
})

test('pasted images are counted, and the line that tells the agent about them is hidden', async t => {
  const c = talk(t, user(`Look at this\n\n${imagesPrompt('[Image #1] is /tmp/a.png, [Image #2] is /tmp/b.png')}`))
  const [item] = (await c.page()).items
  assert.ok(item.kind === 'you')
  assert.deepEqual([item.text, item.images], ['Look at this', 2])
})

test('an edit carries its patch, a command its last line, and a failed or denied one says so', async t => {
  const c = talk(t,
    agent(use('e1', 'Edit', { file_path: 'a.js' }), use('b1', 'Bash', { command: 'npm test', description: 'Run the tests' }), use('b2', 'Bash', { command: 'rm x' })),
    result('e1', 'ok', { structuredPatch: [{ lines: [' a', '-b', '+c', '+d'] }] }),
    result('b1', 'one\n12 passed\n', {}, true),
    result('b2', 'The user doesn\'t want to proceed with this tool use.', 'User rejected tool use', true),
  )
  const [edit, bash, denied] = (await c.page()).items
  assert.ok(edit.kind === 'tool' && bash.kind === 'tool' && denied.kind === 'tool')
  assert.deepEqual([edit.add, edit.del, edit.out], [2, 1, ' a\n-b\n+c\n+d'])
  assert.deepEqual([bash.state, bash.note, bash.about], ['failed', '12 passed', 'Run the tests'])
  assert.deepEqual([denied.state, denied.note, denied.out], ['failed', 'Denied', ''])
})

test('only what changed since comes back, a finished tool in its old place', async t => {
  const c = talk(t, user('Go'), agent(use('b1', 'Bash', { command: 'ls' })))
  const first = await c.page()
  assert.equal(first.isWhole, true)
  assert.deepEqual((await c.page(first.version)).items, [])
  c.add(result('b1', 'a.js'), agent(text('Done.')))
  const next = await c.page(first.version)
  assert.equal(next.isWhole, false)
  assert.deepEqual(next.items.map(i => i.kind), ['tool', 'agent'])
  assert.equal(next.items[0].n, first.items[1].n)
  assert.ok(next.items[1].n > next.items[0].n)
})

test('a transcript that starts over is sent whole', async t => {
  const c = talk(t, user('One'), agent(text('Two')))
  const { version } = await c.page()
  writeFileSync(c.file, `${JSON.stringify(user('New'))}\n`)
  const now = await c.page(version)
  assert.deepEqual([now.isWhole, brief(now.items)], [true, [['you', 'New']]])
})

test('a half-written line waits for its end', async t => {
  const c = talk(t, user('One'))
  const { version } = await c.page()
  const line = JSON.stringify(agent(text('Two')))
  appendFileSync(c.file, line.slice(0, 40))
  assert.deepEqual((await c.page(version)).items, [])
  appendFileSync(c.file, `${line.slice(40)}\n`)
  assert.deepEqual(brief((await c.page(version)).items), [['agent', 'Two']])
})

test('a long talk comes in pages', async t => {
  const c = talk(t, ...Array.from({ length: 200 }, (_, i) => user(`m${i}`)))
  const last = await c.page()
  assert.deepEqual([last.items.length, words(last.items)[0], last.hasOlder], [80, 'm120', true])
  const older = await c.older(last.items[0].n)
  assert.deepEqual([older.items.length, words(older.items)[0], words(older.items)[79], older.hasOlder], [80, 'm40', 'm119', true])
  const first = await c.older(older.items[0].n)
  assert.deepEqual([first.items.length, words(first.items)[0], first.hasOlder], [40, 'm0', false])
})

test('a queued message waits, then joins the talk once', async t => {
  const c = talk(t, user('Go'), { type: 'queue-operation', operation: 'enqueue', timestamp: at, content: 'Also this' }, { type: 'queue-operation', operation: 'enqueue', timestamp: at, content: '<task-notification><task-id>x</task-id></task-notification>' })
  assert.deepEqual((await c.page()).queued, [{ text: 'Also this', images: 0 }])
  c.add({ type: 'queue-operation', operation: 'remove', timestamp: at, content: 'Also this' }, { type: 'attachment', timestamp: at, attachment: { type: 'queued_command', prompt: 'Also this' } })
  const now = await c.page()
  assert.deepEqual([now.queued, brief(now.items)], [[], [['you', 'Go'], ['you', 'Also this']]])
})

const pasted = (s: string, id = '8dfd') => `\n\n<pasted_content id="${id}">\n${s}\n</pasted_content id="${id}">\n`

test('pasted words show as you sent them, with no tags', async t => {
  const c = talk(
    t,
    user(pasted('one\ntwo')),
    user(`Look:${pasted('a log', 'a1')}${pasted('<b>more</b>', 'b2')}\n what broke?`),
    user([text(pasted('with a picture')), { type: 'image' }]),
    user([text('<command-name>/check</command-name>\n<command-args>ENG-1</command-args>'), { type: 'image' }]),
    user(`<command-name>/check</command-name>\n<command-args>ENG-1 a < b${pasted('the log')}</command-args>`),
    user('<pasted_content id="1">\nnever closed'),
    user(pasted('A log:\n<command-name>/check</command-name>\nend')),
  )
  const said = (await c.page()).items.map(i => i.kind === 'you' && [i.command, i.text, i.images])
  assert.deepEqual(said, [['', 'one\ntwo', 0], ['', 'Look:a log<b>more</b> what broke?', 0], ['', 'with a picture', 1], ['/check', 'ENG-1', 1], ['/check', 'ENG-1 a < bthe log', 0], ['', '<pasted_content id="1">\nnever closed', 0], ['', 'A log:\n<command-name>/check</command-name>\nend', 0]])
})

test('pasted words that waited leave the queue when they join the talk', async t => {
  const c = talk(t, user('Go'), { type: 'queue-operation', operation: 'enqueue', timestamp: at, content: 'one\ntwo' })
  assert.deepEqual((await c.page()).queued, [{ text: 'one\ntwo', images: 0 }])
  c.add({ type: 'attachment', timestamp: at, attachment: { type: 'queued_command', prompt: pasted('one\ntwo') } })
  const now = await c.page()
  assert.deepEqual([now.queued, brief(now.items)], [[], [['you', 'Go'], ['you', 'one\ntwo']]])
})

test('words recorded with paste tags wait without them, and leave the queue too', async t => {
  const content = `${pasted('a log')}\nwhy?`
  const images = pasted(`Look\n\n${imagesPrompt('[Image #1] is /tmp/a.png')}`)
  const c = talk(t, { type: 'queue-operation', operation: 'enqueue', timestamp: at, content }, { type: 'queue-operation', operation: 'enqueue', timestamp: at, content: images })
  assert.deepEqual((await c.page()).queued, [{ text: 'a logwhy?', images: 0 }, { text: 'Look', images: 1 }])
  c.add({ type: 'attachment', timestamp: at, attachment: { type: 'queued_command', prompt: content } }, user(images))
  assert.deepEqual((await c.page()).queued, [])
})

test('a message from another agent never waits as one of yours', async t => {
  const waits = (content: string) => ({ type: 'queue-operation', operation: 'enqueue', timestamp: at, content })
  const c = talk(t, waits('<agent-message from="a1">\nDone\n</agent-message>'), waits('<cross-session-message from="b2">\nHi\n</cross-session-message>'), waits('<b>mine</b>'))
  assert.deepEqual((await c.page()).queued, [{ text: '<b>mine</b>', images: 0 }])
})

test('images sent with no text are counted, both in the queue and in the talk', async t => {
  const content = imagesPrompt('[Image #1] is /tmp/a.png, [Image #2] is /tmp/b.png')
  const c = talk(t, user(content), { type: 'queue-operation', operation: 'enqueue', timestamp: at, content })
  const { items: [item], queued } = await c.page()
  assert.ok(item.kind === 'you')
  assert.deepEqual([item.text, item.images, queued], ['', 2, [{ text: '', images: 2 }]])
})

test('a queued skill leaves the queue in its turn, though its row reads otherwise', async t => {
  const c = talk(t, { type: 'queue-operation', operation: 'enqueue', timestamp: at, content: '<task-notification><task-id>x</task-id></task-notification>' }, { type: 'queue-operation', operation: 'enqueue', timestamp: at, content: '/dominus:check ENG-1' }, { type: 'queue-operation', operation: 'dequeue', timestamp: at })
  assert.deepEqual((await c.page()).queued, [{ text: '/dominus:check ENG-1', images: 0 }])
  c.add({ type: 'queue-operation', operation: 'dequeue', timestamp: at }, user('<command-name>/dominus:check</command-name><command-args>ENG-1</command-args>'))
  assert.deepEqual((await c.page()).queued, [])
})

const clockAt = (s: number): string => new Date(Date.parse(at) + s * 1000).toISOString()
const queue = (s: number, operation: string, content?: string) => ({ type: 'queue-operation', operation, timestamp: clockAt(s), ...(content === undefined ? {} : { content }) })

function restarting(t: TestContext, ...first: object[]) {
  const c = talk(t, ...first)
  const feeds = openFeeds({ claudeDir: c.dir })
  const look = async (feed: typeof feeds, more: object, since?: string) => {
    const { version, queued, undelivered } = await feed.page({ ...c.a, ...more }, { since })
    return { version, says: [queued.map(q => q.text), undelivered.map(u => u.text)] }
  }
  return { ...c, kept: (more: object, since?: string) => look(feeds, more, since), fresh: (more: object) => look(openFeeds({ claudeDir: c.dir }), more) }
}

test('a message that waited when the agent’s process ended is not delivered, and no longer waits', async t => {
  const c = restarting(t, user('Go'), queue(10, 'enqueue', `Also the docs\n\n${imagesPrompt('[Image #1] is /tmp/a.png')}`), agent(text('On it.')))
  const before = await c.kept({ startedAt: Date.parse(clockAt(0)) })
  assert.deepEqual(before.says, [['Also the docs'], []])
  const stopped = await c.kept({ stopped: true }, before.version)
  assert.deepEqual(stopped.says, [[], ['Also the docs']])
  assert.notEqual(stopped.version, before.version, 'an app that has the page takes the change, with nothing new in the file')
  const again = { startedAt: Date.parse(clockAt(60)) }
  assert.deepEqual([(await c.kept(again)).says, (await c.fresh(again)).says], [[[], ['Also the docs']], [[], ['Also the docs']]])
  const { items, undelivered: [lost] } = await openFeeds({ claudeDir: c.dir }).page({ ...c.a, ...again }, {})
  assert.deepEqual(lost.images, ['/tmp/a.png'])
  assert.ok(lost.n > items[0].n && lost.n < items[1].n, 'its place is where it was sent')
})

test('a message sent again after it was not delivered shows once, however it goes out', async t => {
  const again = { startedAt: Date.parse(clockAt(60)) }
  const skill = '<command-message>dominus:check</command-message>\n<command-name>/dominus:check</command-name>\n<command-args>ENG-1</command-args>'
  const ways: [string, string, object[]][] = [
    ['typed', 'Also the docs', [user('Also the docs')]],
    ['typed with a picture', 'Also the docs', [user([text('Also the docs'), { type: 'image' }])]],
    ['queued and removed', 'Also the docs', [queue(70, 'enqueue', 'Also the docs'), queue(71, 'remove', 'Also the docs'), { type: 'attachment', timestamp: clockAt(71), attachment: { type: 'queued_command', prompt: 'Also the docs' } }]],
    ['queued and taken', 'Also the docs', [queue(70, 'enqueue', 'Also the docs'), queue(71, 'dequeue'), user('Also the docs')]],
    ['a skill', '/dominus:check ENG-1', [user(skill)]],
    ['taken after all', 'Also the docs', [queue(70, 'dequeue'), user('Also the docs')]],
  ]
  await Promise.all(ways.map(async ([way, sent, rows]) => {
    const c = restarting(t, user('Go'), queue(10, 'enqueue', sent))
    assert.deepEqual((await c.kept(again)).says, [[], [sent]], way)
    c.add(...rows)
    assert.deepEqual([(await c.kept(again)).says, (await c.fresh(again)).says], [[[], []], [[], []]], way)
  }))
})

test('other messages that wait and go leave one that was not delivered where it is', async t => {
  const again = { startedAt: Date.parse(clockAt(60)) }
  const c = restarting(t, user('Go'), queue(10, 'enqueue', 'Also the docs'), queue(70, 'enqueue', 'And the tests'))
  assert.deepEqual((await c.kept(again)).says, [['And the tests'], ['Also the docs']])
  c.add(queue(71, 'dequeue'), user('And the tests'), queue(72, 'enqueue', 'One more'), queue(73, 'popAll'))
  assert.deepEqual([(await c.kept(again)).says, (await c.fresh(again)).says], [[[], ['Also the docs']], [[], ['Also the docs']]])
})

test('a call that began runs before its row is written, and shows once', async t => {
  const c = talk(t, user('Go'), { type: 'call-started', timestamp: at, toolUseId: 'b1', name: 'Bash', input: { command: 'sleep 60' } })
  assert.deepEqual([brief((await c.page()).running), (await c.running()).map(x => x.id)], [[['tool', 'Bash', 'sleep 60', 'running', '']], ['b1']])
  c.add(agent(use('b1', 'Bash', { command: 'sleep 60' })))
  assert.deepEqual([(await c.page()).running, (await c.page()).items.length, (await c.running()).length], [[], 2, 1])
  c.add(result('b1', 'ok'))
  assert.deepEqual(await c.running(), [])
})

test('questions keep their options, and their answers once given', async t => {
  const questions = [{ question: 'Which?', header: 'Pick', multiSelect: true, options: [{ label: 'A', description: 'a' }, { label: 'B', description: 'b' }] }]
  const c = talk(t, agent(use('q1', 'AskUserQuestion', { questions })))
  assert.deepEqual((await c.running())[0].questions, [{ question: 'Which?', header: 'Pick', isMany: true, options: [{ label: 'A', description: 'a' }, { label: 'B', description: 'b' }] }])
  c.add(result('q1', 'Answered', { answers: { 'Which?': 'A, B' } }))
  const [item] = (await c.page()).items
  assert.ok(item.kind === 'tool')
  assert.deepEqual(item.answers, ['A, B'])
})

test('Esc ends what ran, and is said', async t => {
  const c = talk(t, agent(use('b1', 'Bash', { command: 'ls' })), user([text('[Request interrupted by user]')]))
  assert.deepEqual(brief((await c.page()).items), [['tool', 'Bash', 'ls', 'failed', ''], ['notice', 'Interrupted']])
  assert.deepEqual(await c.running(), [])
})

const under = (parentUuid: string | null, uuid: string) => ({ parentUuid, uuid })

test('a message taken back before its answer and sent again shows once, also to an app that had it', async t => {
  const c = talk(t, { ...agent(text('Shall I?')), uuid: 'q' }, user('Yes', under('q', 'y1')), { type: 'attachment', ...under('y1', 'x1'), attachment: { type: 'date' } })
  const first = await c.page()
  assert.deepEqual(brief(first.items), [['agent', 'Shall I?'], ['you', 'Yes']])
  c.add(user('Yes', under('q', 'y2')))
  const now = await c.page(first.version)
  assert.deepEqual([now.isWhole, brief(now.items)], [true, [['agent', 'Shall I?'], ['you', 'Yes']]])
  c.add({ ...agent(text('On it.')), ...under('y2', 'a') })
  const next = await c.page(now.version)
  assert.deepEqual([next.isWhole, brief(next.items)], [false, [['agent', 'On it.']]])
})

test('the first message of a chat taken back gives way to what was sent in its place', async t => {
  const c = talk(t, user('Yes', under(null, 'y1')), user('No', under(null, 'y2')))
  assert.deepEqual(brief((await c.page()).items), [['you', 'No']])
})

test('two messages in a row both stay, and so does one that was answered', async t => {
  const c = talk(t, user('One', under(null, 'u1')), user('Two', under('u1', 'u2')), { ...agent(text('Done.')), ...under('u2', 'a') }, user('Three', under('u1', 'u3')))
  assert.deepEqual(brief((await c.page()).items), [['you', 'One'], ['you', 'Two'], ['agent', 'Done.'], ['you', 'Three']])
  const bare = talk(t, user('One'), user('Two'))
  assert.deepEqual(brief((await bare.page()).items), [['you', 'One'], ['you', 'Two']])
})

test('a message the agent handed back leaves the talk, and one it answered never does', async t => {
  const c = talk(t, user('Go'), agent(text('Shall I?')), user('Yes'))
  const first = await c.page()
  const asked = await c.unanswered()
  assert.ok(asked)
  assert.equal(asked.text, 'Yes')
  await c.unsend(asked.n)
  const now = await c.page(first.version)
  assert.deepEqual([now.isWhole, brief(now.items)], [true, [['you', 'Go'], ['agent', 'Shall I?']]])
  assert.equal(await c.unanswered(), null)
  c.add(user('No'), agent(text('Fine.')))
  const { items } = await c.page(now.version)
  assert.deepEqual(brief(items), [['you', 'No'], ['agent', 'Fine.']])
  assert.equal(await c.unanswered(), null)
  await c.unsend(items[0].n)
  assert.deepEqual(brief((await c.page()).items).slice(-2), [['you', 'No'], ['agent', 'Fine.']])
})

test('no transcript yet is an empty talk', async () => {
  assert.deepEqual((await openFeeds({ claudeDir: '/nowhere' }).page({ id: 's-none', cwd: CWD }, {})).items, [])
})

const IS_ROOT = process.getuid?.() === 0 && 'root reads every file'
const OUT = 'a line of output like any other\n'.repeat(300)
const step = (i: number): object[] => [
  user(`Step ${i}`),
  agent(text(`Doing ${i}`), use(`a${i}`, 'Bash', { command: `run ${i}` }), use(`b${i}`, 'Read', { file_path: `f${i}.js` })),
  ...(i > 0 ? [result(`b${i - 1}`, OUT, { file: { numLines: i } })] : []),
  result(`a${i}`, `${OUT}passed ${i}`, {}, i % 7 === 0),
  ...(i % 50 === 49 ? [user([text('[Request interrupted by user]')])] : []),
]
const steps = (from: number, to: number): object[] => Array.from({ length: to - from }, (_, i) => step(from + i)).flat()

function readAtOnce(file: string): ChatItem[] {
  const all = newFeed({ path: file, cwd: CWD })
  let next = 0
  hearLines(all, readFileSync(file).toString('latin1').split('\n').map(line => {
    const at = next
    next += line.length + 1
    return { at, text: Buffer.from(line, 'latin1').toString('utf8') }
  }))
  return all.entries.flatMap(e => e.item ?? [])
}

type Talk = ReturnType<typeof talk>
async function backFrom(c: Talk, items: ChatItem[]): Promise<ChatItem[]> {
  const { items: more, hasOlder } = await c.older(items[0].n)
  const all = [...more, ...items]
  return hasOlder ? backFrom(c, all) : all
}

test('a long chat goes back to its start, nothing missing, doubled or out of order, results from another page included', async t => {
  const c = talk(t, ...steps(0, 400))
  assert.ok(statSync(c.file).size > 6 << 20, 'long enough that only its end is read first')
  const last = await c.page()
  assert.deepEqual([last.items.length, last.hasOlder], [80, true])
  const all = await backFrom(c, last.items)
  assert.deepEqual(all, readAtOnce(c.file))
  assert.equal(new Set(all.map(i => i.n)).size, all.length)
  assert.deepEqual(await backFrom(c, (await c.page()).items), all, 'and again, once only its end is kept in memory')
})

test('a long chat that grows while it is read keeps its numbers and version, and each new line comes once', async t => {
  const c = talk(t, ...steps(0, 400))
  const first = await c.page()
  let known = first
  let items = first.items
  const older = backFrom(c, first.items)
  for (let i = 400; i < 430; i++) {
    c.add(...step(i))
    known = await c.page(known.version)
    assert.equal(known.isWhole, false)
    const changed = new Map(known.items.map(x => [x.n, x]))
    const had = new Set(items.map(x => x.n))
    items = [...items.map(x => changed.get(x.n) ?? x), ...known.items.filter(x => !had.has(x.n))]
  }
  const back = await older
  const now = await c.page(known.version)
  assert.deepEqual([now.isWhole, now.items], [false, []], 'reading the rest makes nothing new of what the app has')
  const all = readAtOnce(c.file)
  assert.deepEqual(items, all.slice(-items.length))
  assert.deepEqual(back.slice(0, -80), all.slice(0, back.length - 80))
})

test('a message handed back while a long chat is read stays out of it', async t => {
  const c = talk(t, ...steps(0, 400), user('Yes'))
  await c.page()
  const asked = await c.unanswered()
  assert.ok(asked)
  await c.unsend(asked.n)
  const { items } = await c.page()
  const all = await backFrom(c, items)
  assert.deepEqual(all, readAtOnce(c.file).slice(0, -1))
  assert.deepEqual((await c.page()).items, items)
})

test('older messages with one that took the place of another come whole', async t => {
  const sent = (i: number) => [user(`Old ${i}`, under(`q${i}`, `o${i}`)), user(`New ${i}`, under(`q${i}`, `n${i}`)), { ...agent(text(`Reply ${i}`)), ...under(`n${i}`, `q${i + 1}`) }]
  const c = talk(t, ...Array.from({ length: 400 }, (_, i) => sent(i)).flat())
  const all = await backFrom(c, (await c.page()).items)
  assert.deepEqual(words(all), Array.from({ length: 400 }, (_, i) => [`New ${i}`, `Reply ${i}`]).flat())
})

test('what waits, runs and holds from before the end of a long chat is known once the rest is read, and told', async t => {
  const c = talk(t,
    { type: 'permission-mode', timestamp: at, permissionMode: 'plan' },
    { type: 'queue-operation', operation: 'enqueue', timestamp: at, content: 'Also this' },
    agent(use('long', 'Agent', { prompt: 'Look around' })),
    ...steps(0, 49),
    ...steps(50, 98),
    ...steps(100, 148),
    ...steps(150, 198),
  )
  const first = await c.page()
  await c.isSettled
  const now = await c.page(first.version)
  assert.deepEqual([now.isWhole, now.items, now.mode, now.queued], [false, [], 'plan', [{ text: 'Also this', images: 0 }]])
  assert.notEqual(now.version, first.version)
  assert.ok((await c.running()).some(x => x.id === 'long'))
})

test('a long chat replaced while its rest is read starts over, with nothing of the old one', async t => {
  const c = talk(t, ...steps(0, 400))
  const first = await c.page()
  const older = c.older(first.items[0].n)
  writeFileSync(`${c.file}.new`, `${JSON.stringify(user('New'))}\n`)
  renameSync(`${c.file}.new`, c.file)
  const now = await c.page(first.version)
  assert.deepEqual([now.isWhole, now.hasOlder, brief(now.items)], [true, false, [['you', 'New']]])
  await older
  assert.deepEqual(brief((await c.page()).items), [['you', 'New']])
})

test('older messages that can’t be read are an error, never an empty page that asks for more', { skip: IS_ROOT }, async t => {
  const c = talk(t, ...steps(0, 400))
  const all = await backFrom(c, (await c.page()).items)
  chmodSync(c.file, 0)
  await assert.rejects(c.older(all[200].n), /EACCES/)
  chmodSync(c.file, 0o600)
  assert.deepEqual((await c.older(all[200].n)).items, all.slice(120, 200))
})

test('older messages of a chat rewritten in place are an error, and the chat then starts over', async t => {
  const c = talk(t, ...steps(0, 400))
  const first = await c.page()
  const all = await backFrom(c, first.items)
  writeFileSync(c.file, `${' '.repeat(statSync(c.file).size - 1)}\n`)
  const isHalfInMemory = all.at(-200)!.n
  await assert.rejects(c.older(isHalfInMemory), /read/)
  assert.equal((await c.page(first.version)).isWhole, true)
})

test('a rest that can’t be read is read when it is asked for again', { skip: IS_ROOT }, async t => {
  const [a, b] = [talk(t, ...steps(0, 400)), talk(t, ...steps(0, 400))]
  const feeds = openFeeds({ claudeDir: a.dir })
  const file = join(a.dir, 'projects', '-work-api', `${b.a.id}.jsonl`)
  renameSync(b.file, file)
  await feeds.page(a.a, {})
  const { items } = await feeds.page(b.a, {})
  chmodSync(file, 0)
  const onAndOn = async (n: number): Promise<void> => onAndOn((await feeds.page(b.a, { before: n })).items[0].n)
  await assert.rejects(onAndOn(items[0].n), /EACCES/)
  chmodSync(file, 0o600)
  const back = async (had: ChatItem[]): Promise<ChatItem[]> => {
    const more = await feeds.page(b.a, { before: had[0].n })
    const all = [...more.items, ...had]
    return more.hasOlder ? back(all) : all
  }
  assert.deepEqual(await back(items), readAtOnce(file))
})

test('letters cut where one piece of a long chat ends and the next begins come whole', async t => {
  const c = talk(t, ...Array.from({ length: 300 }, (_, i) => agent(text(`${i} ${'€'.repeat(5000 + i)}`))))
  const all = await backFrom(c, (await c.page()).items)
  assert.deepEqual(words(all), Array.from({ length: 300 }, (_, i) => `${i} ${'€'.repeat(5000 + i)}`))
})

test('a chat over the limit goes back as far as the limit, and no further', async t => {
  const c = talk(t, user('Too long ago'))
  truncateSync(c.file, 70 << 20)
  c.add(user('Cut by the limit'), ...steps(0, 250))
  const all = await backFrom(c, (await c.page()).items)
  assert.deepEqual(words(all).slice(0, 3), ['Step 0', 'Doing 0', 'run 0'])
  assert.equal(all.length, 250 * 4 + 5)
  assert.equal(new Set(all.map(i => i.n)).size, all.length)
})

const shot = (i: number, size: number) => [agent(use(`s${i}`, 'Read', { file_path: `${i}.png` })), result(`s${i}`, [{ type: 'image', source: { type: 'base64', data: 'iVBORw0K'.repeat(size / 8) } }])]

test('a chat full of screenshots is read about once to open it, not again and again', { skip: !existsSync('/proc/self/io') && 'needs /proc' }, async t => {
  const c = talk(t, ...Array.from({ length: 100 }, (_, i) => shot(i, 1 << 17)).flat())
  const read = () => Number(/^rchar: (\d+)/m.exec(readFileSync('/proc/self/io', 'utf8'))?.[1])
  const { size } = statSync(c.file)
  const was = read()
  assert.equal((await c.page()).items.length, 80)
  const times = (read() - was) / size
  assert.ok(times < 1.5, `read ${times.toFixed(1)} times`)
})

test('going back over many screenshots never holds other work up for all of them', async t => {
  const SIZE = 1 << 19
  const shots = Array.from({ length: 80 }, (_, i) => shot(i, SIZE)).flat()
  const c = talk(t, ...shots, ...Array.from({ length: 250 }, (_, i) => agent(text(`m${i}`))))
  const all = await backFrom(c, (await c.page()).items)
  let [inThisTurn, most, total, isDone] = [0, 0, 0, false]
  const real = JSON.parse
  t.mock.method(JSON, 'parse', (...given: Parameters<typeof JSON.parse>): unknown => {
    if (given[0].length > SIZE) {
      total++
      most = Math.max(most, ++inThisTurn)
    }
    return real(...given)
  })
  const turn = () => {
    inThisTurn = 0
    if (!isDone) setImmediate(turn)
  }
  setImmediate(turn)
  try {
    assert.equal((await c.older(all[80].n)).items.length, 80)
  } finally {
    isDone = true
  }
  assert.ok(total >= 80, `only ${total} screenshots were read`)
  assert.ok(most <= 8, `${most} of ${total} screenshots were read before other work got a turn`)
})

async function isBeforeOthers(work: () => Promise<unknown>): Promise<boolean> {
  let isOthersTurn = false
  setImmediate(() => (isOthersTurn = true))
  await work()
  return !isOthersTurn
}

test('a small chat, what grew in one and a subagent of it are answered before any other work gets a turn', async t => {
  const c = talk(t, ...steps(0, 100), starts('a1', 'helper'), isSent('a1'))
  assert.ok(statSync(c.file).size > 1 << 20)
  helper(c, 'agent-1', { toolUseId: 'a1', description: 'helper' }, ...steps(0, 100))
  assert.equal(await isBeforeOthers(() => c.page()), true, 'the first time')
  const { version } = await c.page()
  assert.equal(await isBeforeOthers(() => c.page(version)), true, 'with nothing new')
  c.add(...steps(100, 110))
  assert.equal(await isBeforeOthers(() => c.page(version)), true, 'after it grew')
  assert.equal(await isBeforeOthers(() => c.subagent('agent-1')), true, 'its subagent')
  assert.equal((await c.page(version)).items.length, 40)
})

test('a small chat is read once, and an unchanged one is not opened again', { skip: IS_ROOT || (!existsSync('/proc/self/io') && 'needs /proc') }, async t => {
  const c = talk(t, ...steps(0, 100))
  const read = () => Number(/^rchar: (\d+)/m.exec(readFileSync('/proc/self/io', 'utf8'))?.[1])
  const was = read()
  const first = await c.page()
  const times = (read() - was) / statSync(c.file).size
  assert.ok(times > 0.9 && times < 1.2, `read ${times.toFixed(1)} times`)
  chmodSync(c.file, 0)
  const again = await c.page(first.version)
  assert.deepEqual([again.version, again.problem], [first.version, ''])
})

test('other work gets its turn many times while a long chat is opened and read', async t => {
  const c = talk(t, { type: 'permission-mode', timestamp: at, permissionMode: 'plan' }, ...steps(0, 1200))
  const most = statSync(c.file).size / (4 << 20)
  let turns = 0
  let isDone = false
  const turn = () => {
    turns++
    if (!isDone) setImmediate(turn)
  }
  setImmediate(turn)
  await c.page()
  await c.isSettled
  isDone = true
  assert.ok(turns > most, `${turns} turns for ${most * 4} MB`)
})

const later = new Date('2026-12-30T10:05:00.000Z')
function helper(c: Talk, id: string, meta: object, ...entries: object[]) {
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
const agentsOf = (page: { agents: Subagent[] }) => page.agents.map(x => [x.name, x.state, x.doing])
const starts = (id: string, description: string) => agent(use(id, 'Agent', { description, prompt: 'Look' }))
const isSent = (id: string) => result(id, 'Async agent launched', { isAsync: true })

test('a subagent shows what it does now, then the first line of its report, and only its own change is sent', async t => {
  const c = talk(t, user('Fix it'), starts('a1', 'Check the callers'), isSent('a1'), agent(text('Meanwhile.')))
  assert.equal((await c.page()).agents.length, 0, 'it has no transcript yet')
  const write = helper(c, 'agent-1', { toolUseId: 'a1', description: 'Check the callers' }, user('Look'), agent(use('g', 'Grep', { pattern: 'parse' })))
  const first = (await c.page())
  assert.deepEqual(agentsOf(first), [['Check the callers', 'working', 'Grep parse']])
  assert.deepEqual((await c.page(first.version)).items, [])
  assert.equal((await c.page(first.version)).version, first.version)
  write({ finished: true }, result('g', '4 files'), agent(text('## Two callers\nBoth are safe.')))
  const next = (await c.page(first.version))
  assert.deepEqual(next.items.map(i => i.n), [first.items[1].n])
  const [x] = next.agents
  assert.deepEqual([x.state, x.doing, x.endedAt - x.startedAt], ['done', 'Two callers', 300_000])
})

const ended = (id: string, status: string, when = later) => user(`<task-notification><task-id>1</task-id><tool-use-id>${id}</tool-use-id><status>${status}</status><summary>Ended</summary></task-notification>`, { timestamp: when.toISOString() })

test('a subagent that failed, was stopped, was interrupted or outlived its agent’s process no longer works', async t => {
  const c = talk(t, user('Go'), ...['a1', 'a2', 'a3', 'a4'].flatMap(id => [starts(id, id), isSent(id)]),
    ended('a1', 'failed'), ended('a2', 'killed'))
  for (const id of ['a1', 'a2', 'a4']) helper(c, `agent-${id}`, { toolUseId: id, description: id }, user('Look'))
  helper(c, 'agent-a3', { toolUseId: 'a3', description: 'a3', finished: true }, user('Look'), user([text('[Request interrupted by user]')]))
  const states = async (startedAt?: number) => (await openFeeds({ claudeDir: c.dir }).page({ ...c.a, startedAt }, {})).agents.map(x => x.state)
  assert.deepEqual(await states(), ['failed', 'stopped', 'stopped', 'working'])
  assert.deepEqual(await states(later.getTime() + 1), ['failed', 'stopped', 'stopped', 'stopped'])
})

test('a subagent that failed and then went on works again', async t => {
  const c = talk(t, user('Go'), starts('a1', 'again'), isSent('a1'), ended('a1', 'failed', new Date(later.getTime() - 60_000)))
  helper(c, 'agent-1', { toolUseId: 'a1', description: 'again' }, user('Look'), agent(use('g', 'Grep', { pattern: 'x' })))
  assert.deepEqual(agentsOf((await c.page())), [['again', 'working', 'Grep x']])
})

const clock = (s: number) => new Date(later.getTime() + s * 1000)
const from = (s: number, e: object) => ({ ...e, timestamp: clock(s).toISOString() })
const noticeOf = (id: string, summary: string, status = 'completed') => `<task-notification>\n<task-id>x${id}</task-id>\n<tool-use-id>${id}</tool-use-id>\n<status>${status}</status>\n<summary>${summary}</summary>\n</task-notification>`
const PAUSE = 'Agent "Set A" is waiting on its own background work'
const END = 'Agent "Set A" finished'
const said = (s: number, summary: string, status?: string) => from(s, user(noticeOf('a1', summary, status)))
const runs = (s: number, id: string, command: string) => from(s, agent(use(id, 'Bash', { command })))
const says = (s: number, words: string) => from(s, agent(text(words)))

function setA(t: TestContext) {
  const c = talk(t, user('Go'), starts('a1', 'Set A'), isSent('a1'))
  const write = helper(c, 'agent-1', { toolUseId: 'a1', description: 'Set A' }, user('Test it'), runs(0, 'b1', './test.sh'), from(1, result('b1', 'Running in the background')))
  const now = async () => (await c.page()).items.flatMap(i => (i.kind === 'tool' && i.agent ? [i.agent] : []))
  const state = async () => (await now()).map(x => x.state).join()
  return { c, write, now, state }
}

test('a subagent that waits for its own background work stays in the list, goes back to work, and is done only when it ends', async t => {
  const { c, write, now, state } = setA(t)
  assert.equal(await state(), 'working')
  write({ finished: true }, says(2, 'I’ll carry on once the tests end.'))
  c.add(said(3, PAUSE), from(3, user('And this')))
  const first = await c.page()
  const [x] = first.agents
  assert.deepEqual([x.state, x.doing, x.endedAt], ['waiting', 'Bash ./test.sh', 0], 'also after your next message')
  write({}, from(60, user(noticeOf('b1', 'Background command "Run the tests" completed (exit code 0)'))))
  const next = await c.page(first.version)
  assert.deepEqual([next.agents[0].state, next.items.length], ['working', 1], 'the change is sent without a reload')
  write({ finished: true }, says(70, 'One more run.'))
  c.add(said(71, PAUSE))
  assert.equal(await state(), 'waiting', 'a second pause')
  write({}, runs(90, 'b2', 'git diff'))
  assert.equal(await state(), 'working')
  write({ finished: true }, says(95, 'All green.'))
  assert.equal(await state(), 'done', 'before its notice is there')
  c.add(said(96, END))
  assert.deepEqual(agentsOf({ agents: await now() }), [['Set A', 'done', 'All green.']])
})

test('a subagent that carries on counts as working, also while its file still says it finished', async t => {
  const { c, write, state } = setA(t)
  write({ finished: true }, says(2, 'Waiting.'))
  c.add(said(3, PAUSE))
  assert.equal(await state(), 'waiting')
  write({ finished: true }, runs(4, 'b2', 'git diff'))
  assert.equal(await state(), 'working')
})

test('a notice counts from when it was queued, and not again when the agent reads it', async t => {
  const { c, write, state } = setA(t)
  const queued = (s: number, summary: string) => from(s, { type: 'queue-operation', operation: 'enqueue', content: noticeOf('a1', summary) })
  write({ finished: true }, says(2, 'Waiting.'))
  c.add(queued(3, PAUSE))
  assert.equal(await state(), 'waiting')
  write({}, runs(4, 'b2', 'git diff'))
  c.add(said(20, PAUSE))
  assert.equal(await state(), 'working', 'it carried on before the agent read the notice')
  write({ finished: true }, says(30, 'Waiting again.'))
  c.add(queued(31, PAUSE), queued(50, END), said(60, PAUSE))
  assert.equal(await state(), 'done', 'an older notice read late doesn’t bring it back')
  c.add(said(60, END))
  assert.equal(await state(), 'done')
})

test('a waiting subagent that fails, is stopped or outlives its agent’s process no longer waits', async t => {
  for (const [status, summary, state] of [['failed', 'Agent "Set A" failed', 'failed'], ['killed', 'Agent "Set A" was stopped', 'stopped']]) {
    const a = setA(t)
    a.write({ finished: true }, says(2, 'Waiting.'))
    a.c.add(said(3, PAUSE), said(4, summary, status))
    assert.equal(await a.state(), state)
  }
  const { c, write, state } = setA(t)
  write({ finished: true }, says(2, 'Waiting.'))
  c.add(said(3, PAUSE))
  assert.equal(await state(), 'waiting')
  const restarted = await openFeeds({ claudeDir: c.dir }).page({ ...c.a, startedAt: clock(60).getTime() }, {})
  assert.deepEqual(restarted.agents.map(x => x.state), ['stopped'])
})

test('a pause in words Claude Code doesn’t use today shows as done', async t => {
  const { c, write, state } = setA(t)
  write({ finished: true }, says(2, 'Waiting.'))
  c.add(said(3, 'Agent "Set A" paused for its own background work'))
  assert.equal(await state(), 'done')
  c.add(said(4, 'Agent "Is waiting on its own background work" finished'))
  assert.equal(await state(), 'done')
})

test('agents done before your last message leave the list, and one still working stays', async t => {
  const c = talk(t, user('Go'), starts('a1', 'old'), isSent('a1'), starts('a2', 'slow'), isSent('a2'), user('And this'), starts('a3', 'new'), isSent('a3'))
  helper(c, 'agent-1', { toolUseId: 'a1', description: 'old', finished: true }, user('Look'))
  helper(c, 'agent-2', { toolUseId: 'a2', description: 'slow' }, user('Look'))
  helper(c, 'agent-3', { toolUseId: 'a3', description: 'new', finished: true }, user('Look'))
  assert.deepEqual((await c.page()).agents.map(x => x.name), ['slow', 'new'])
})

test('a subagent’s own conversation, with the one it started, and none for an id it doesn’t have', async t => {
  const c = talk(t, user('Go'), starts('a1', 'outer'), isSent('a1'))
  helper(c, 'agent-1', { toolUseId: 'a1', description: 'outer' }, user('Look around'), agent(text('Looking.')), starts('b1', 'inner'), isSent('b1'))
  helper(c, 'agent-2', { toolUseId: 'b1', description: 'inner', spawnDepth: 2 }, user('Deeper'))
  const page = await c.subagent('agent-1')
  assert.ok(page)
  assert.deepEqual(brief(page.items).slice(0, 2), [['you', 'Look around'], ['agent', 'Looking.']])
  assert.deepEqual(agentsOf(page), [['inner', 'working', '']])
  assert.deepEqual((await c.page()).agents.map(x => x.name), ['outer'])
  assert.equal(await c.subagent('../../secrets'), null)
})

test('a report handed back with a tool call shows as what the subagent said', async t => {
  const c = talk(t, user('Go'), starts('a1', 'outer'), isSent('a1'))
  helper(c, 'agent-1', { toolUseId: 'a1', description: 'outer', finished: true }, user('Look'), agent(use('h', 'SubagentHandback', { message: '**Verdict:** safe.\n\nMore.' })), result('h', 'Report delivered to your caller.'))
  assert.deepEqual(agentsOf((await c.page())), [['outer', 'done', 'Verdict: safe.']])
  assert.deepEqual(brief((await c.subagent('agent-1'))?.items ?? []), [['you', 'Look'], ['agent', '**Verdict:** safe.\n\nMore.']])
})

test('task calls make the list and never show in the talk, and one that failed changes nothing', async t => {
  const c = talk(t, user('Go'),
    agent(use('t1', 'TaskCreate', { subject: 'Fix the loop' })), result('t1', 'ok', { task: { id: '1' } }),
    agent(use('t2', 'TaskUpdate', { taskId: '1', status: 'in_progress' })), result('t2', 'ok', { success: true }),
    agent(use('t3', 'TaskUpdate', { taskId: '1', status: 'completed' })), result('t3', 'no', 'Error', true))
  const first = (await c.page())
  assert.deepEqual([brief(first.items), first.tasks], [[['you', 'Go']], [{ id: '1', text: 'Fix the loop', state: 'doing' }]])
  c.add(agent(use('t4', 'TaskUpdate', { taskId: '1', status: 'completed' })), result('t4', 'ok', { success: true }))
  const next = (await c.page(first.version))
  assert.notEqual(next.version, first.version)
  assert.deepEqual([next.items, next.tasks.map(x => x.state)], [[], ['done']])
})

test('tasks and subagents from before the end of a long chat are there once the rest is read, and told', async t => {
  const c = talk(t, user('Go'),
    agent(use('t1', 'TaskCreate', { subject: 'Fix the loop' })), result('t1', 'ok', { task: { id: '1' } }),
    starts('early', 'Look around'), isSent('early'),
    ...steps(0, 400).filter(e => !JSON.stringify(e).includes('"Step ')),
    starts('late', 'Look again'), isSent('late'))
  for (const [id, call] of [['agent-1', 'early'], ['agent-2', 'late']]) helper(c, id, { toolUseId: call, description: id }, user('Look'), agent(use('g', 'Grep', { pattern: id })))
  const first = await c.page()
  assert.deepEqual([first.tasks, agentsOf(first)], [[], [['agent-2', 'working', 'Grep agent-2']]], 'only the end is read')
  await c.isSettled
  const now = await c.page(first.version)
  assert.deepEqual([now.isWhole, now.tasks.map(x => x.text), now.agents.map(x => x.name)], [false, ['Fix the loop'], ['agent-1', 'agent-2']])
  const last = new Set(first.items.map(x => x.n))
  assert.deepEqual(now.items.filter(x => last.has(x.n)), [], 'nothing the app has is sent again')
})

test('an agent that was started long ago and still works keeps its state in a chat that went on', async t => {
  const c = talk(t, user('Go'), starts('a1', 'slow'), isSent('a1'))
  const write = helper(c, 'agent-1', { toolUseId: 'a1', description: 'slow' }, user('Look'))
  await c.page()
  c.add(...Array.from({ length: 400 }, (_, i) => agent(text(`m${i}`))))
  const { version } = await c.page()
  write({ finished: true }, agent(text('All safe.')))
  const now = await c.page(version)
  assert.deepEqual([agentsOf(now), now.items.map(x => x.kind)], [[['slow', 'done', 'All safe.']], ['tool']])
})

test('a subagent’s own long conversation goes back to its start, and others get their turn meanwhile', async t => {
  const c = talk(t, user('Go'), starts('a1', 'outer'), isSent('a1'))
  helper(c, 'agent-1', { toolUseId: 'a1', description: 'outer' }, ...steps(0, 400))
  let turns = 0
  let isDone = false
  const turn = () => {
    turns++
    if (!isDone) setImmediate(turn)
  }
  setImmediate(turn)
  const back = async (before?: number): Promise<ChatItem[]> => {
    const page = await c.subagent('agent-1', before)
    assert.ok(page)
    return page.hasOlder ? [...await back(page.items[0].n), ...page.items] : page.items
  }
  const all = await back()
  isDone = true
  assert.deepEqual(words(all).filter(w => w.startsWith('Step ')), Array.from({ length: 400 }, (_, i) => `Step ${i}`))
  assert.equal(new Set(all.map(i => i.n)).size, all.length)
  assert.ok(turns > 12, `${turns} turns`)
})

test('a usage limit API error is marked so the chat checks for an auto-continue banner, and other errors are not', async t => {
  const apiError = (msg: string, code?: string) => ({ type: 'assistant', timestamp: at, isApiErrorMessage: true, ...(code ? { apiError: code } : {}), message: { role: 'assistant', model: '<synthetic>', content: [text(msg)] } })
  const c = talk(
    t,
    apiError("You've hit your 5-hour limit · resets 5:50pm (America/New_York)"),
    apiError('API Error', 'usage_limit_reached'),
    apiError('API Error: Connection lost mid-response.', 'connection_failed'),
    agent(text('You hit your usage limit reached example.')),
  )
  const items = (await c.page()).items
  assert.deepEqual(items.map(i => [i.kind, i.kind === 'notice' && i.isBad, i.kind === 'notice' && i.isLimit === true]), [
    ['notice', true, true],
    ['notice', true, true],
    ['notice', true, false],
    ['agent', false, false],
  ])
})

const ran = (id: string, name: string, input: object) => ({ type: 'assistant', timestamp: at, message: { role: 'assistant', model: 'm', content: [{ type: 'tool_use', id, name, input }] } })
const came = (id: string, result: object) => ({ type: 'user', timestamp: at, toolUseResult: result, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } })
const noted = (task: string, more: string) => ({ type: 'user', timestamp: at, message: { role: 'user', content: `<task-notification>\n<task-id>${task}</task-id>\n<summary>s</summary>\n${more}\n</task-notification>` } })

test('background commands and monitors are listed until they end or are stopped', async t => {
  const started = [
    ran('u1', 'Bash', { command: 'npm run soak', description: 'Soak test', run_in_background: true }),
    came('u1', { backgroundTaskId: 'b1' }),
    ran('u2', 'Monitor', { description: 'Watch the pipeline', command: 'watch.sh' }),
    came('u2', { taskId: 'm1', persistent: true, timeoutMs: 0 }),
    ran('u3', 'Bash', { command: 'sleep 9', run_in_background: true }),
    came('u3', { backgroundTaskId: 'b2' }),
  ]
  const c = talk(t, ...started)
  assert.deepEqual((await c.page()).commands.map(x => x.id), ['b1', 'm1', 'b2'])
  const over = talk(t, ...started, noted('m1', '<event>still here</event>'), noted('b1', '<status>completed</status>'), ran('u4', 'TaskStop', { task_id: 'b2' }), came('u4', { task_id: 'b2' }))
  assert.deepEqual((await over.page()).commands.map(x => x.id), ['m1'])
})

const printed = (out: string) => ({ type: 'user', timestamp: at, message: { role: 'user', content: `<local-command-stdout>${out}</local-command-stdout>` } })

test('the page tells the model and effort in use, and a switch changes them before the next reply', async t => {
  const c = talk(t, { ...agent({ type: 'text', text: 'Hi' }), effort: 'high' })
  const first = await c.page()
  assert.deepEqual([first.model, first.effort], ['Opus 5.5', 'high'])
  for (const [out, model, effort] of [
    ['Set model to `Sonnet 5.6` for this session only with `low` effort', 'Sonnet 5.6', 'low'],
    ['Set model to Haiku 5.5 and saved as your default for new sessions', 'Haiku 5.5', 'low'],
    ['Set model to `Opus 5.6` for this session only with `xHigh` effort', 'Opus 5.6', 'xhigh'],
    ['Set effort level to max (this session only): Maximum capability', 'Opus 5.6', 'max'],
    ['Kept model as `Opus 5.6`', 'Opus 5.6', 'max'],
  ]) {
    c.add(printed(out))
    const now = await c.page(first.version)
    assert.deepEqual([now.model, now.effort], [model, effort], out)
  }
})

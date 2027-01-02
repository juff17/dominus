import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ChatItem, Subagent, Task } from '../../../../../backend/services/chat/items.ts'
import { NOTHING_PICKED, NO_TALK, type Page, type ToolItem, blocksOf, givenOf, halted, isArrived, isPicked, keptFrom, latestOf, limitOf, merged, openGroup, pickedUp, summary, tasksShown, toggled, withOlder, withOther, withUndelivered, withoutFar, workingFirst } from './model.ts'

const you = (n: number, text: string, command = ''): ChatItem => ({ kind: 'you', n, at: 0, text, command, images: 0 })
const agent = (n: number, text: string): ChatItem => ({ kind: 'agent', n, at: 0, text })
const tool = (n: number, name: string, what = '', more: Partial<ToolItem> = {}): ToolItem => ({ kind: 'tool', n, at: 0, id: `t${n}`, name, what, input: '', about: '', state: 'done', note: '', out: '', add: 0, del: 0, questions: [], answers: [], agent: null, ...more })
const page = (items: ChatItem[], more: Partial<Page> = {}): Page => ({ version: 'v', isWhole: false, items, hasOlder: false, running: [], queued: [], undelivered: [], tasks: [], agents: [], commands: [], mode: '', model: '', effort: '', problem: '', isWatched: true, ...more })

test('a change lands in its place, a new item at the end, and an old one you haven’t scrolled to is left out', () => {
  const was = { ...NO_TALK, items: [tool(5, 'Bash', 'ls', { state: 'running' })], hasOlder: true }
  const now = merged(was, page([tool(2, 'Read'), tool(5, 'Bash', 'ls'), agent(6, 'Done')]))
  assert.deepEqual(now.items.map(i => i.n), [5, 6])
  assert.ok(now.items[0].kind === 'tool' && now.items[0].state === 'done')
  assert.equal(now.hasOlder, true)
})

test('a whole page replaces all, and older items go in front once', () => {
  const whole = merged({ ...NO_TALK, items: [you(0, 'old')] }, page([you(3, 'new')], { isWhole: true, hasOlder: true }))
  assert.deepEqual([whole.items.map(i => i.n), whole.hasOlder], [[3], true])
  const all = withOlder(whole, page([you(2, 'b'), you(3, 'new')]))
  assert.deepEqual([all.items.map(i => i.n), all.hasOlder], [[2, 3], false])
})

test('tool calls in a row are one group, and only the last group of a busy agent is open', () => {
  const blocks = blocksOf([you(0, 'Go'), tool(1, 'Read'), tool(2, 'Bash'), agent(3, 'Hm'), tool(4, 'Edit')])
  assert.deepEqual(blocks.map(b => [b.kind, b.n]), [['item', 0], ['tools', 1], ['item', 3], ['tools', 4]])
  assert.deepEqual([openGroup(blocks, true), openGroup(blocks, false)], [4, -1])
})

test('what is far above can go once a page of it is left over, never with a group cut in two', () => {
  const talkOf = (n: number) => Array.from({ length: n }, (_, i) => agent(i * 10, `Line ${i}`))
  assert.equal(keptFrom(blocksOf(talkOf(159))), null)
  assert.equal(keptFrom(blocksOf(talkOf(160))), 800)
  const tools = Array.from({ length: 50 }, (_, i) => tool(2000 + i, 'Bash'))
  assert.equal(keptFrom(blocksOf([...talkOf(160), ...tools, ...talkOf(60).map(x => ({ ...x, n: x.n + 3000 }))])), 2000)
  assert.equal(keptFrom(blocksOf([...talkOf(160), ...tools])), 1010, 'a long group folds into one line, so more stays')
})

test('with the far part gone the rest stays as it was, and there is older to read again', () => {
  const was = { ...NO_TALK, version: 'v1', items: [you(1, 'a'), agent(2, 'b'), agent(3, 'c')] }
  const now = withoutFar(was, 2)
  assert.deepEqual([now.items.map(i => i.n), now.hasOlder, now.version, now.items[0] === was.items[1]], [[2, 3], true, 'v1', true])
  assert.deepEqual(withOlder(now, page([you(1, 'a')])).items.map(i => i.n), [1, 2, 3])
})

test('a group says what it did, a file read twice once', () => {
  assert.equal(summary([tool(1, 'Read', 'a.js'), tool(2, 'Read', 'a.js'), tool(3, 'Read', 'b.js'), tool(4, 'Bash'), tool(5, 'Write', 'c.js'), tool(6, 'thing (MCP)')]), 'Read 2 files, ran 1 command, edited 1 file, used 1 tool')
})

test('a message has arrived once it is queued or in the talk after it was sent', () => {
  const sent = { id: 1, text: '/check ENG-1', images: 0, after: 2 }
  assert.equal(isArrived(sent, { ...NO_TALK, items: [you(1, 'ENG-1', '/check')] }), false, 'the same words from before don’t count')
  assert.equal(isArrived(sent, { ...NO_TALK, items: [you(3, 'ENG-1', '/check')] }), true)
  assert.equal(isArrived(sent, { ...NO_TALK, queued: [{ text: '/check ENG-1', images: 0 }] }), true)
})

test('a message that was not delivered sits where it was sent, and waits for its page when that is older', () => {
  const lost = (n: number) => ({ n, text: 'Also the docs', images: [] })
  const blocks = blocksOf([you(1, 'Go'), tool(2, 'Read'), tool(5, 'Bash'), agent(8, 'Done')])
  const at = (n: number, hasOlder = false) => withUndelivered(blocks, [lost(n)], hasOlder).map(b => b.n)
  assert.deepEqual([at(3), at(7), at(9)], [[1, 2, 3, 8], [1, 2, 7, 8], [1, 2, 8, 9]])
  assert.deepEqual([at(0), at(0, true)], [[0, 1, 2, 8], [1, 2, 8]])
  assert.deepEqual(withUndelivered([], [lost(4)], false).map(b => b.n), [4])
})

test('images sent with no text arrive like words do', () => {
  const sent = { id: 1, text: '', images: 1, after: 2 }
  const at = (n: number): ChatItem => ({ kind: 'you', n, at: 0, text: '', command: '', images: 1 })
  assert.equal(isArrived(sent, { ...NO_TALK, items: [at(1)] }), false)
  assert.equal(isArrived(sent, { ...NO_TALK, items: [at(3)] }), true)
  assert.equal(isArrived(sent, { ...NO_TALK, queued: [{ text: '', images: 1 }] }), true)
})

test('one answer replaces the other, several add up, and your own words count once written', () => {
  const single = withOther(toggled(NOTHING_PICKED, 1, false), false)
  assert.deepEqual([single.picks, isPicked(single)], [[], false])
  assert.deepEqual(givenOf({ ...single, other: ' x ' }), { picks: [], other: 'x' })
  assert.deepEqual(givenOf({ ...single, other: 'one \n\n two\n' }), { picks: [], other: 'one two' })
  assert.deepEqual(givenOf(toggled({ ...single, other: 'x' }, 0, false)), { picks: [0], other: '' })
  const many = toggled(toggled(toggled(NOTHING_PICKED, 2, true), 0, true), 2, true)
  assert.deepEqual(givenOf(many), { picks: [0], other: '' })
})

const helper = (id: string, more: Partial<Subagent> = {}): Subagent => ({ id, name: id, type: 'Explore', state: 'working', doing: '', startedAt: 1, endedAt: 0, ...more })
const todos = (...states: Task['state'][]): Task[] => states.map((state, i) => ({ id: String(i + 1), text: '', state }))
const ids = (list: readonly { id: string }[]) => list.map(x => x.id).join('')

test('subagents in a row are one block of their own, between the other tool calls', () => {
  const blocks = blocksOf([tool(1, 'Read'), tool(2, 'Agent', 'a', { agent: helper('a') }), tool(3, 'Agent', 'b', { agent: helper('b') }), tool(4, 'Agent', 'c'), tool(5, 'Bash')])
  assert.deepEqual(blocks.map(b => [b.kind, b.n]), [['tools', 1], ['agents', 2], ['tools', 4]])
  assert.ok(blocks[1].kind === 'agents')
  assert.equal(ids(blocks[1].agents), 'ab')
})

test('at most five tasks show: the last one done, the one being done and what comes next', () => {
  assert.equal(ids(tasksShown(todos('done', 'done', 'doing'))), '123')
  assert.equal(ids(tasksShown(todos('done', 'done', 'done', 'doing', 'todo', 'todo', 'todo', 'todo'))), '34567')
  assert.equal(ids(tasksShown(todos('done', 'done', 'done', 'done', 'done', 'todo', 'todo'))), '34567')
  assert.equal(ids(tasksShown(todos('done', 'done', 'done', 'done', 'done', 'done'))), '23456')
})

test('agents at work come first, then the ones that wait, then the ones that ended last', () => {
  assert.equal(ids(workingFirst([helper('a', { state: 'done', endedAt: 5 }), helper('b'), helper('c', { state: 'failed', endedAt: 9 }), helper('w', { state: 'waiting' }), helper('d')])), 'bdwca')
})

test('once the agent stops, none of its subagents still works or waits, and an open one follows its latest state', () => {
  const talk = { ...NO_TALK, items: [tool(1, 'Agent', '', { agent: helper('a') })], agents: [helper('b'), helper('w', { state: 'waiting' })] }
  const now = halted(talk)
  assert.deepEqual([latestOf(now, helper('a')).state, latestOf(now, helper('b')).state, latestOf(now, helper('w')).state, latestOf(now, helper('c')).state], ['stopped', 'stopped', 'stopped', 'working'])
})

test('a message handed back keeps its words, with its pictures when they are still here and their paths when not', () => {
  const kept = [{ n: 3, path: '/a.png', url: 'blob:a' }, { n: 4, path: '/b.png', url: 'blob:b' }]
  assert.deepEqual(pickedUp({ text: 'Yes, but keep the tests', images: [] }, []), { text: 'Yes, but keep the tests', images: [] })
  assert.deepEqual(pickedUp({ text: 'See [Image #1]', images: ['/a.png', '/b.png'] }, kept), { text: 'See [Image #1]', images: [{ n: 1, path: '/a.png', url: 'blob:a' }, { n: 2, path: '/b.png', url: 'blob:b' }] })
  assert.deepEqual(pickedUp({ text: 'See it', images: ['/a.png', '/c.png'] }, kept), { text: 'See it\n[Image #1] is /a.png\n[Image #2] is /c.png', images: [] })
  assert.deepEqual(pickedUp({ text: '', images: ['/c.png'] }, []), { text: '[Image #1] is /c.png', images: [] })
})

test('a usage limit lasts past later notices, and ends once anyone says something', () => {
  const hit: ChatItem = { kind: 'notice', n: 1, at: 0, text: "You've hit your 5-hour limit · resets 5:50pm (America/New_York)", isBad: true, isLimit: true }
  const note: ChatItem = { kind: 'notice', n: 2, at: 0, text: 'Background command completed', isBad: false }
  assert.deepEqual(limitOf([hit, note]), { n: 1, title: '5-hour limit reached', resets: 'Resets 5:50pm (America/New_York).' })
  assert.equal(limitOf([hit, note, { kind: 'agent', n: 3, at: 0, text: 'Back' }]), null)
  assert.equal(limitOf([note]), null)
})

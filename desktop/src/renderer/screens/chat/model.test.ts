import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ChatItem } from '../../../../../backend/services/chat/items.ts'
import { NOTHING_PICKED, NO_TALK, type Page, type ToolItem, blocksOf, givenOf, isArrived, isPicked, merged, openGroup, summary, toggled, withOlder, withOther } from './model.ts'

const you = (n: number, text: string, command = ''): ChatItem => ({ kind: 'you', n, at: 0, text, command, images: 0 })
const agent = (n: number, text: string): ChatItem => ({ kind: 'agent', n, at: 0, text })
const tool = (n: number, name: string, what = '', more: Partial<ToolItem> = {}): ToolItem => ({ kind: 'tool', n, at: 0, id: `t${n}`, name, what, input: '', about: '', state: 'done', note: '', out: '', add: 0, del: 0, questions: [], answers: [], ...more })
const page = (items: ChatItem[], more: Partial<Page> = {}): Page => ({ version: 'v', isWhole: false, items, hasOlder: false, running: [], queued: [], mode: '', problem: '', isWatched: true, ...more })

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

test('a group says what it did, a file read twice once', () => {
  assert.equal(summary([tool(1, 'Read', 'a.js'), tool(2, 'Read', 'a.js'), tool(3, 'Read', 'b.js'), tool(4, 'Bash'), tool(5, 'Write', 'c.js'), tool(6, 'thing (MCP)')]), 'Read 2 files, ran 1 command, edited 1 file, used 1 tool')
})

test('a message has arrived once it is queued or in the talk after it was sent', () => {
  const sent = { id: 1, text: '/check ENG-1', images: 0, after: 2 }
  assert.equal(isArrived(sent, { ...NO_TALK, items: [you(1, 'ENG-1', '/check')] }), false, 'the same words from before don’t count')
  assert.equal(isArrived(sent, { ...NO_TALK, items: [you(3, 'ENG-1', '/check')] }), true)
  assert.equal(isArrived(sent, { ...NO_TALK, queued: [{ text: '/check ENG-1', images: 0 }] }), true)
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

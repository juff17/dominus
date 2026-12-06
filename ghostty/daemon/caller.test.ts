import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Agent } from '../agents/classify.ts'
import type { Snapshot } from '../services/snapshot.ts'
import { callerOf, callerSnapshot, ownsNote, ownsProposal } from './caller.ts'
import { Problem } from './http.ts'

const agent = (id: string, pid: number, extra: Partial<Agent> = {}): Agent => ({ id, pid, pane: null, stopped: false, ...extra }) as Agent
const agents = [agent('s-a', 100, { pane: { pane: '%3' } as Agent['pane'] }), agent('s-b', 200), agent('s-c', 300), agent('s-c2', 300), agent('s-old', 400, { stopped: true })]

const refused = (header: string | undefined) => {
  try {
    callerOf(header, agents)
  } catch (err) {
    assert.ok(err instanceof Problem)
    return [err.status, err.type]
  }
  return null
}

test('the caller is the one running agent with that pid', () => {
  assert.equal(callerOf('100', agents).id, 's-a')
  assert.equal(callerOf(['200'], agents).id, 's-b')
})

test('no caller, one that is not a pid, an unknown, stopped or shared pid: 403 unknown-caller', () => {
  for (const h of [undefined, '', 'abc', '0', '-5', '100; 200', '999', '400', '300']) assert.deepEqual(refused(h), [403, 'unknown-caller'], String(h))
})

test("a proposal or note is the caller's by its session, else by its pane on the tab server", () => {
  const a = agents[0]
  assert.ok(ownsProposal(a, { claude_session: 's-a' }, agents))
  assert.ok(!ownsProposal(a, { claude_session: 's-b' }, agents))
  assert.ok(ownsProposal(a, { pane: '%3' }, agents))
  assert.ok(!ownsProposal(a, { pane: '%3', tmux: '/tmp/tmux-1000/ghostty-layout,1,0' }, agents))
  assert.ok(ownsNote(a, { session: 's-a', pane: '' }, agents))
  assert.ok(!ownsNote(a, { session: 's-b', pane: '%3' }, agents))
  assert.ok(!ownsNote(a, { session: '', pane: '' }, agents))
})

test("the caller's snapshot keeps every agent and count, and only its own proposals and notes", () => {
  const p = (id: string, agentId: string | null) => ({ id, agentId }) as Snapshot['proposals'][number]
  const n = (file: string, session: string) => ({ file, session, pane: '', title: '', message: '', at: 0 })
  const s = { agents: [{ id: 's-a' }, { id: 's-b' }], counts: { proposals: 2, notes: 2 }, proposals: [p('1', 's-a'), p('2', 's-b')], handed: [p('3', 's-b'), p('4', null)], notes: [n('x', 's-a'), n('y', 's-b')] } as unknown as Snapshot
  const mine = callerSnapshot(s, agents[0], agents)
  assert.equal(mine.agents.length, 2)
  assert.deepEqual(mine.counts, s.counts)
  assert.deepEqual(mine.proposals.map(x => x.id), ['1'])
  assert.deepEqual(mine.handed, [])
  assert.deepEqual(mine.notes.map(x => x.file), ['x'])
})

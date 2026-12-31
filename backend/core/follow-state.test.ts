import assert from 'node:assert/strict'
import { test } from 'node:test'
import { type ChangeMessage, type State as AnyState, covers, type cut } from './changes.ts'
import { type Stale, type Whole, followState } from './follow-state.ts'

type State = { agents: { id: string }[] }
const whole = (run: string, seq: number, ...ids: string[]): Whole<State> => ({ run, seq, agents: ids.map(id => ({ id })) })
const added = (run: string, seq: number, id: string, n: number, reads: string[] = []): ChangeMessage => ({ run, seq, lists: { agents: { set: [{ id }], n } }, rest: {}, reads })

function app() {
  const answers: ((state: Whole<State> | null) => void)[] = []
  const heard: Stale[] = []
  const mismatches: unknown[] = []
  const following = followState<State>({ askWhole: () => new Promise(done => void answers.push(done)), onState: (_, stale) => void heard.push(stale), onMismatch: what => void mismatches.push(what) })
  const answer = async (i: number, state: Whole<State> | null) => {
    answers[i](state)
    await new Promise(setImmediate)
  }
  return { following, answers, answer, heard, mismatches, ids: () => following.held()?.state.agents.map(a => a.id) }
}

test('a message heard twice changes nothing, asks for nothing and is no mismatch', () => {
  const { following, answers, heard, mismatches, ids } = app()
  following.whole(whole('r1', 1, 'a', 'b'))
  const closed: ChangeMessage = { run: 'r1', seq: 2, lists: { agents: { gone: ['a'], n: 1 } }, rest: {}, reads: [] }
  following.changes(closed)
  following.changes(closed)
  assert.deepEqual([ids(), answers.length, heard.length, mismatches], [['b'], 0, 2, []])
})

test('a whole state asked of a backend that has restarted since never replaces the new one’s', async () => {
  const { following, answer, ids } = app()
  void following.ask()
  following.whole(whole('r2', 1, 'new'))
  await answer(0, whole('r1', 9, 'old'))
  assert.deepEqual(ids(), ['new'])
})

test('a change heard while the window still waits for its first state makes what it names be read again', async () => {
  const { following, answers, answer, heard, ids } = app()
  void following.ask()
  following.changes(added('r1', 5, 'b', 2, ['/v1/todos']))
  await answer(0, whole('r1', 5, 'a', 'b'))
  assert.deepEqual([ids(), heard, answers.length], [['a', 'b'], [[], ['/v1/todos']], 1])
})

test('after a gap the whole state is asked for once, everything is read again, and later messages are kept', async () => {
  const { following, answers, answer, heard, ids } = app()
  following.whole(whole('r1', 1, 'a'))
  following.changes(added('r1', 3, 'c', 3))
  following.changes(added('r1', 4, 'd', 4, ['/v1/hub']))
  await answer(0, whole('r1', 3, 'a', 'b', 'c'))
  assert.deepEqual([ids(), heard, answers.length], [['a', 'b', 'c', 'd'], [[], 'all', ['/v1/hub']], 1])
})

test('a check that finds other content under the same number says so once, shows the right state and reads everything again', async () => {
  const { following, answer, heard, mismatches, ids } = app()
  following.whole(whole('r1', 4, 'a'))
  const checked = following.check()
  await answer(0, whole('r1', 4, 'a', 'b'))
  await checked
  assert.deepEqual([mismatches, ids(), heard], [[{ seq: 4, parts: ['agents'] }], ['a', 'b'], [[], 'all']])
  const again = following.check()
  await answer(1, whole('r1', 4, 'a', 'b'))
  await again
  assert.deepEqual([mismatches.length, heard.length], [1, 2], 'the same content is no mismatch')
})

test('a list that ends with another size than the backend’s is a mismatch, and the whole state is asked for', () => {
  const { following, answers, mismatches } = app()
  following.whole(whole('r1', 1, 'a'))
  following.changes(added('r1', 2, 'b', 3))
  assert.deepEqual([mismatches, answers.length], [[{ seq: 2, parts: ['agents'] }], 1])
})

test('a read is named by its own path or by a part that stands for any value, never by one above it', () => {
  assert.ok(covers('/v1/tickets', '/v1/tickets?x=1'))
  assert.ok(covers('/v1/proposals/{proposalId}/diff', '/v1/proposals/1001-push/diff'))
  assert.ok(!covers('/v1/tickets', '/v1/tickets/drafts'))
  assert.ok(!covers('/v1/proposals/1001-push', '/v1/proposals/1002-reply'))
})

test('a state whose top-level fields may be left out can’t be cut, as a field that goes away is never sent', () => {
  type Takes<S extends AnyState> = S extends Parameters<typeof cut<S>>[0] ? true : false
  const takes: [Takes<{ at: number; agents: object[] }>, Takes<{ at?: number }>, Takes<{ at: number | undefined }>] = [true, false, false]
  assert.deepEqual(takes, [true, false, false])
})

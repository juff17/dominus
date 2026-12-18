import assert from 'node:assert/strict'
import { test } from 'node:test'
import { type Holder, terminalHolds, typeRelay } from './holds.ts'

const claim = (o: { isShown?: boolean; isForced?: boolean } = {}) => ({ agentId: 's-1', isShown: true, isForced: false, ...o })

test('a shown terminal stays where it is until another window forces it', () => {
  const told: Holder[][] = []
  const holds = terminalHolds(h => told.push(h))
  holds.take(1, claim())
  holds.take(1, claim())
  holds.take(2, claim())
  assert.equal(holds.holder('s-1'), 1)
  holds.take(2, claim({ isForced: true }))
  assert.equal(holds.holder('s-1'), 2)
  assert.deepEqual(told, [[{ agentId: 's-1', win: 1, isShown: true }], [{ agentId: 's-1', win: 2, isShown: true }]])
})

test('a hidden terminal gives way to a shown one, never to another hidden one', () => {
  const holds = terminalHolds(() => {})
  holds.take(1, claim({ isShown: false }))
  holds.take(2, claim({ isShown: false }))
  assert.equal(holds.holder('s-1'), 1)
  holds.take(2, claim())
  assert.equal(holds.holder('s-1'), 2)
  holds.take(2, claim({ isShown: false }))
  holds.take(1, claim())
  assert.equal(holds.holder('s-1'), 1)
})

test('every window hears that a terminal was hidden, so one that waits for it can ask', () => {
  const told: Holder[][] = []
  const holds = terminalHolds(h => told.push(h))
  holds.take(1, claim())
  holds.take(1, claim({ isShown: false }))
  assert.deepEqual(told.at(-1), [{ agentId: 's-1', win: 1, isShown: false }])
  holds.take(2, claim())
  assert.equal(holds.holder('s-1'), 2)
})

test('only its holder drops a terminal, and a closed window drops all of its own', () => {
  const holds = terminalHolds(() => {})
  holds.take(1, claim())
  holds.take(1, { ...claim(), agentId: 's-2' })
  holds.take(2, { ...claim(), agentId: 's-3' })
  holds.drop(2, 's-1')
  assert.equal(holds.holder('s-1'), 1)
  holds.dropAll(1)
  assert.deepEqual(holds.list(), [{ agentId: 's-3', win: 2, isShown: true }])
})

test('text typed for another window is answered by that window, or fails when it closes', async () => {
  const relay = typeRelay()
  const reqs: number[] = []
  const first = relay.ask(1, r => reqs.push(r))
  const second = relay.ask(1, r => reqs.push(r))
  relay.answer(2, reqs[0] as number, 'not yours')
  relay.answer(1, reqs[0] as number, '')
  relay.gone(1)
  assert.equal(await first, '')
  assert.match(await second, /closed/)
})

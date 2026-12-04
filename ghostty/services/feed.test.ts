import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ApiEvent } from '../core/api.ts'
import { agentsFeed, follow } from './feed.ts'
import type { Snapshot } from './snapshot.ts'

// A stand-in for events(): the test pushes what dominusd would send.
function stream() {
  let push: (e: ApiEvent) => void = () => {}
  let stopped = false
  const events = (on: (e: ApiEvent) => void) => {
    push = on
    return () => void (stopped = true)
  }
  return { events, push: (e: ApiEvent) => push(e), stopped: () => stopped }
}

const snap = (ids: string[]) => ({ at: 1, agents: ids.map(id => ({ id })) }) as unknown as Snapshot

test('a feed hands on each snapshot, says down once per outage, and up once it answers again', () => {
  const s = stream()
  const said: string[] = []
  const stop = follow({ snapshot: x => said.push(`snap ${x.agents.length}`), down: err => said.push(`down ${err}`), up: () => said.push('up') }, s.events)
  s.push({ type: 'connection', data: { isUp: true } })
  s.push({ type: 'snapshot', data: snap(['a', 'b']) })
  s.push({ type: 'connection', data: { isUp: false, err: 'ECONNREFUSED' } })
  s.push({ type: 'connection', data: { isUp: false, err: 'ECONNREFUSED' } })
  s.push({ type: 'connection', data: { isUp: true } })
  s.push({ type: 'actionResult', data: {} })
  assert.deepEqual(said, ['snap 2', 'down ECONNREFUSED', 'up'])
  stop()
  assert.equal(s.stopped(), true)
})

test('agentsFeed follows only once asked, and is null until the first snapshot', () => {
  let starts = 0
  let feed: { snapshot?: (s: Snapshot) => void } = {}
  const agents = agentsFeed(f => {
    starts++
    feed = f
    return () => {}
  })
  assert.equal(starts, 0, 'a world that never asks never connects')
  assert.equal(agents(), null)
  assert.equal(starts, 1)
  feed.snapshot?.(snap(['a']))
  assert.deepEqual(agents()?.map(a => a.id), ['a'])
  assert.equal(starts, 1)
})

test("agentsFeed's first waits for the first snapshot, and gives up after its time", async () => {
  let feed: { snapshot?: (s: Snapshot) => void; down?: (err: string) => void; up?: () => void } = {}
  const agents = agentsFeed(f => {
    feed = f
    return () => {}
  })
  const waited = agents.first(1000)
  feed.snapshot?.(snap(['a', 'b']))
  assert.deepEqual((await waited)?.map(a => a.id), ['a', 'b'])
  assert.deepEqual((await agents.first())?.map(a => a.id), ['a', 'b'], 'once had, at once')

  const none = agentsFeed(() => () => {})
  assert.equal(await none.first(10), null, 'dominusd down: the popup goes on without it')
})

test('agentsFeed says when dominusd stopped answering, until it sends again', () => {
  let feed: { snapshot?: (s: Snapshot) => void; down?: (err: string) => void; up?: () => void } = {}
  const agents = agentsFeed(f => {
    feed = f
    return () => {}
  })
  agents()
  feed.snapshot?.(snap(['a']))
  assert.equal(agents.isDown(), false)
  feed.down?.('ECONNREFUSED')
  assert.equal(agents.isDown(), true)
  assert.deepEqual(agents()?.map(a => a.id), ['a'], 'the last list stays')
  feed.snapshot?.(snap(['a']))
  assert.equal(agents.isDown(), false)
})

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { logger } from '../core/log.ts'
import { openRequests } from './requests.ts'
import { type Running, stopping } from './stopping.ts'

function bench(more: Partial<Running> = {}) {
  const did: string[] = []
  const say = (what: string) => () => void did.push(what)
  const requests = openRequests()
  const stops = stopping({
    engine: { settled: async () => {}, saveUnsaved: say('unsaved saved'), underWay: () => [] },
    hub: { settled: async () => {}, closeStreams: say('streams closed'), underWay: () => [] },
    requests,
    runner: { stop: async () => [] },
    mcp: { drain: async () => {}, close: say('mcp closed') },
    server: { close: say('server closed'), closeIdleConnections: () => {}, closeAllConnections: say('connections closed') },
    watching: { stop: say('agents left'), clearTabs: async () => void did.push('tabs cleared') },
    stopLooking: () => {},
    markSending: () => {},
    note: (title, message) => void did.push(`${title}: ${message}`),
    closeData: say('data closed'),
    letGo: say('let go'),
    exit: say('exit'),
    log: logger('dominusd'),
    ...more,
  })
  return { did, requests, stops }
}
const turn = () => new Promise(setImmediate)

test('asked to finish, it refuses new changes at once and stays open until those under way end', async () => {
  const sending = Promise.withResolvers<void>()
  const b = bench({ engine: { settled: () => sending.promise, saveUnsaved: () => {}, underWay: () => [] } })
  const end = b.requests.begin('POST /v1/things', true)
  const done = b.stops.finish('command')
  assert.equal(b.requests.areChangesRefused(), true)
  await turn()
  assert.deepEqual(b.did, [])
  end()
  await turn()
  assert.deepEqual(b.did, [], 'an approval is still being sent')
  sending.resolve()
  await done
  assert.equal(b.did.at(-1), 'exit')
})

test('the data is closed before its place is given up, so the next one never opens it too, and the tabs keep their marks', async () => {
  const b = bench()
  await b.stops.finish('app')
  assert.ok(b.did.indexOf('data closed') < b.did.indexOf('let go'), b.did.join())
  assert.ok(b.did.indexOf('unsaved saved') < b.did.indexOf('data closed'), b.did.join())
  assert.equal(b.did.includes('tabs cleared'), false)
})

test('an approval that starts while it closes is waited for, before the data is closed', async () => {
  const sending = Promise.withResolvers<void>()
  let asked = 0
  const b = bench({ engine: { settled: async () => (++asked > 1 ? sending.promise : undefined), saveUnsaved: () => {}, underWay: () => [] } })
  const done = b.stops.finish('app')
  // ast-grep-ignore: await-in-loop
  while (!b.did.includes('agents left')) await turn()
  await turn()
  assert.equal(b.did.includes('data closed'), false)
  sending.resolve()
  await done
  assert.equal(b.did.at(-1), 'exit')
})

test('work that never ends can’t hold it past the limit', async () => {
  const b = bench({ hub: { settled: () => new Promise(() => {}), closeStreams: () => {}, underWay: () => [] }, finishMs: 20 })
  await b.stops.finish('app')
  assert.deepEqual(b.did.slice(-2), ['let go', 'exit'])
  const signaled = bench({ hub: { settled: () => new Promise(() => {}), closeStreams: () => {}, underWay: () => [] }, finishMs: 20 })
  await signaled.stops.stop('SIGTERM')
  assert.equal(signaled.did.at(-1), 'exit')
})

test('what the limit cuts off is said in one note, without the approvals, which say so themselves', async () => {
  const never = () => new Promise<void>(() => {})
  const actions = [{ action: 'file draft', id: 'd12' }, { action: 'approve proposal', id: '1001-push' }, { action: 'start agent', id: '' }]
  const cut = () => bench({ hub: { settled: never, closeStreams: () => {}, underWay: () => actions }, engine: { settled: never, saveUnsaved: () => {}, underWay: () => ['1001-push', '1002-auto'] }, finishMs: 20 })
  const b = cut()
  b.requests.begin('PUT /v1/hub', true)
  b.requests.begin('POST /v1/tickets/drafts/d12/file?wait=true', true)
  await b.stops.finish('app')
  const said = b.did.filter(x => /before all was done/.test(x))
  assert.deepEqual(said, ['Dominus stopped before all was done: It waited 3 minutes for file draft d12, start agent, PUT /v1/hub. Check whether that went through before you do it again.'])
  assert.ok(b.did.indexOf(said[0]) < b.did.indexOf('data closed'), 'noted after the data was closed')
  const signaled = cut()
  await signaled.stops.stop('SIGTERM')
  assert.equal(signaled.did.filter(x => /before all was done/.test(x)).length, 1)
  const approvals = bench({ engine: { settled: never, saveUnsaved: () => {}, underWay: () => ['1001-push'] }, finishMs: 20 })
  await approvals.stops.finish('app')
  assert.equal(approvals.did.some(x => /before all was done/.test(x)), false)
})

test('a change the limit cuts off is said too, though no action of the hub runs', async () => {
  const b = bench({ finishMs: 20 })
  b.requests.begin('PUT /v1/hub', true)
  await b.stops.finish('app')
  assert.equal(b.did.filter(x => /PUT \/v1\/hub/.test(x)).length, 1)
})

test('asked twice, or signaled while it finishes, it stops once', async () => {
  const sending = Promise.withResolvers<void>()
  const b = bench({ engine: { settled: () => sending.promise, saveUnsaved: () => {}, underWay: () => [] } })
  const [first, second] = [b.stops.finish('app'), b.stops.finish('command')]
  await second
  assert.equal(b.did.length, 0)
  const signaled = b.stops.stop('SIGTERM')
  await turn()
  assert.ok(b.did.includes('server closed'), 'a signal closes the API at once')
  sending.resolve()
  await Promise.all([first, signaled])
  assert.equal(b.did.filter(x => x === 'exit').length, 1)
  assert.equal(b.did.filter(x => x === 'let go').length, 1)
})

test('a read that was let in still ends its count, and is no reason to wait', async () => {
  const requests = openRequests()
  const end = requests.begin('GET /v1/things', false)
  await requests.changesDone()
  let isIdle = false
  void requests.idle().then(() => (isIdle = true))
  await turn()
  assert.equal(isIdle, false)
  end()
  end()
  await turn()
  assert.equal(isIdle, true)
})

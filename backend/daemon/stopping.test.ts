import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { type Server, createServer, request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'
import { logger } from '../core/log.ts'
import { listen } from './dominusd.ts'
import { ownSocket } from './own-socket.ts'
import { openRequests } from './requests.ts'
import { type Running, StopReason, stopping } from './stopping.ts'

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

test('it says it is ending from the moment it is asked to, so what can only wait can stop waiting', async () => {
  for (const end of ['finish', 'stop'] as const) {
    const b = bench()
    assert.equal(b.stops.isEnding(), false)
    const done = end === 'finish' ? b.stops.finish('command') : b.stops.stop(StopReason.Asked)
    assert.equal(b.stops.isEnding(), true, end)
    await done
  }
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

const { socketsBlocked }: { socketsBlocked(): Promise<string | false> } = await import(new URL('../../tests/harness.mjs', import.meta.url).href)
const sockets = { skip: await socketsBlocked() }

const ask = (path: string): Promise<string> =>
  new Promise(resolve => {
    const req = request({ socketPath: path, agent: false }, res => {
      let text = ''
      res.setEncoding('utf8').on('data', (part: string) => void (text += part)).on('end', () => resolve(text))
    })
    req.on('error', (err: NodeJS.ErrnoException) => resolve(String(err.code)))
    req.end()
  })

function place(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'own-socket-'))
  const path = join(dir, 'api.sock')
  const servers: Server[] = []
  t.after(() => {
    for (const s of servers) {
      s.closeAllConnections()
      s.close()
    }
    rmSync(dir, { recursive: true, force: true })
  })
  const serves = async (name: string, server = createServer((_, res) => void res.end(name))) => {
    servers.push(server)
    await listen(server, path)
    return { server, own: ownSocket(path, server) }
  }
  const stopped = async ({ server, own }: Awaited<ReturnType<typeof serves>>, reason: StopReason) => {
    const b = bench({ server: { close: own.close, closeIdleConnections: () => server.closeIdleConnections(), closeAllConnections: () => server.closeAllConnections() }, letGo: own.remove })
    await b.stops.stop(reason)
    assert.equal(b.did.at(-1), 'exit')
  }
  return { path, serves, stopped }
}

test('one that was replaced leaves the socket of the one that took its place, also when a signal stops it first', sockets, async t => {
  for (const reason of [StopReason.Replaced, 'SIGTERM'] as const) {
    const p = place(t)
    const first = await p.serves('first')
    const second = await p.serves('second')
    await p.stopped(first, reason)
    assert.equal(await ask(p.path), 'second', reason)
    assert.deepEqual([first.own.isOurs(), second.own.isOurs()], [false, true])
  }
})

test('one that was replaced closes the connections it still has', sockets, async t => {
  const p = place(t)
  const asked = Promise.withResolvers<void>()
  const first = await p.serves('first', createServer(() => asked.resolve()))
  const waiting = ask(p.path)
  await asked.promise
  await p.serves('second')
  await p.stopped(first, StopReason.Replaced)
  assert.equal(await waiting, 'ECONNRESET')
})

test('an ordinary stop removes its own socket and answers no more', sockets, async t => {
  for (const reason of [StopReason.Asked, StopReason.Idle, 'SIGTERM'] as const) {
    const p = place(t)
    const only = await p.serves('only')
    assert.equal(only.own.isOurs(), true)
    await p.stopped(only, reason)
    assert.deepEqual([existsSync(p.path), await ask(p.path)], [false, 'ENOENT'], reason)
  }
})

test('a socket that is gone is no longer its own', sockets, async t => {
  const p = place(t)
  const only = await p.serves('only')
  rmSync(p.path)
  assert.equal(only.own.isOurs(), false)
})

test('one that was replaced gives up its place before its last work, and leaves the tabs to the next', async () => {
  const sending = Promise.withResolvers<void>()
  const b = bench({ engine: { settled: () => sending.promise, saveUnsaved: () => {}, underWay: () => [] } })
  const done = b.stops.stop(StopReason.Replaced)
  await turn()
  const early = [...b.did]
  sending.resolve()
  await done
  assert.deepEqual(['let go', 'tabs cleared', 'exit'].map(what => early.includes(what)), [true, false, false])
  assert.deepEqual([b.did.includes('tabs cleared'), b.did.at(-1)], [false, 'exit'])
})

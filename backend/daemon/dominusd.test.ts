import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { type Server, createServer, request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { logger } from '../core/log.ts'
import type { Scope, Tokens } from '../server/auth.ts'
import { type Hub, createHub } from './context.ts'
import type { Snapshot } from './snapshot.ts'
import { handler } from './dominusd.ts'
import { openRequests } from './requests.ts'
import { ACTION_FAILED, Problem, ok, route } from '../server/http.ts'

const { listening, socketsBlocked }: { listening(server: Server, path: string): Promise<void>; socketsBlocked(): Promise<string | false> } = await import(new URL('../../tests/harness.mjs', import.meta.url).href)

test('a request whose client hung up counts as under way until its handler settles', { skip: await socketsBlocked() }, async () => {
  const requests = openRequests()
  let finish = (): void => {}
  let entered = (): void => {}
  const inside = new Promise<void>(r => (entered = r))
  const slow = route('POST', '/v1/slow', 'act', async () => {
    entered()
    await new Promise<void>(r => (finish = r))
    return ok({ done: true })
  })
  const tok = { grantOf: () => ({ scopes: new Set(['act']), isCallerBound: false }), scopesOf: () => new Set(['act']) } as unknown as Tokens
  const server = createServer(handler({} as Hub, [slow], () => {}, tok, undefined, requests))
  const hungUp = new Promise<void>(r => server.once('request', (_req, res) => res.once('close', r)))
  const socketPath = join(mkdtempSync(join(tmpdir(), 'dominusd-')), 'api.sock')
  await listening(server, socketPath)
  try {
    const req = request({ socketPath, path: '/v1/slow', method: 'POST', headers: { authorization: 'Bearer x' } })
    req.on('error', () => {})
    req.end()
    await inside
    req.destroy()
    await hungUp
    let idle = false
    void requests.idle().then(() => (idle = true))
    await new Promise(setImmediate)
    assert.equal(idle, false, 'the handler still runs')
    finish()
    await requests.idle()
  } finally {
    await new Promise(r => server.close(r))
  }
})

async function until(isSo: () => boolean, why: string): Promise<void> {
  for (const end = Date.now() + 5000; !isSo(); ) {
    if (Date.now() > end) assert.fail(why)
    await new Promise(r => setTimeout(r, 5))
  }
}

const reader: Tokens = {
  grantOf: () => ({ scopes: new Set<Scope>(['read']), isCallerBound: false }),
  scopesOf: () => new Set<Scope>(['read']),
  mint: () => '',
  list: () => [],
  revoke: () => false,
}

test('a streaming reply leaves the in-flight count once it starts but still counts as an open stream, so a stop needn’t wait for it and a waiting watcher keeps dominusd up', { skip: await socketsBlocked() }, async () => {
  const requests = openRequests()
  const ctx = createHub({ log: logger('dominusd'), apis: [], sendsChanges: () => true, modules: () => [], snapshot: () => ({}) as Snapshot })
  let opened = (): void => {}
  const streaming = new Promise<void>(r => (opened = r))
  const feed = route('GET', '/v1/feed', 'read', () => ({
    status: 200,
    stream: to => {
      const release = ctx.hold(to)
      opened()
      return release
    },
  }))
  const server = createServer(handler(ctx, [feed], () => {}, reader, undefined, requests))
  const socketPath = join(mkdtempSync(join(tmpdir(), 'dominusd-')), 'api.sock')
  await listening(server, socketPath)
  const why = 'A reply that streams must leave the in-flight count once it starts, or a stop waits for it in vain. Its open stream is what keeps dominusd up.'
  try {
    const req = request({ socketPath, path: '/v1/feed', headers: { authorization: 'Bearer x' } })
    req.on('error', () => {})
    req.end()
    await streaming
    let idle = false
    void requests.idle().then(() => (idle = true))
    await until(() => idle, why)
    assert.equal(ctx.streams(), 1, why)
    req.destroy()
    await until(() => ctx.streams() === 0, 'a stream whose client hung up stops keeping dominusd up')
  } finally {
    server.closeAllConnections()
    await new Promise(r => server.close(r))
  }
})

test('a change is told once it is answered, also one that failed, and again once its work ends; a read, a refusal or dictated audio is not', { skip: await socketsBlocked() }, async () => {
  let told = 0
  const work = Promise.withResolvers<{ isOk: boolean }>()
  const table = [
    route('GET', '/v1/things', 'act', () => ok({})),
    route('POST', '/v1/things', 'act', () => ok({})),
    route('POST', '/v1/refused', 'act', () => {
      throw new Problem(409, 'no', 'No')
    }),
    route('POST', '/v1/dictation/sessions/{dictationId}/audio', 'act', () => ok({})),
    route('POST', '/v1/failed', 'act', () => {
      throw new Problem(409, ACTION_FAILED, 'It moved')
    }),
    route('POST', '/v1/slow', 'act', () => ({ status: 202, json: {}, outcome: work.promise })),
  ]
  const tok: Tokens = { ...reader, grantOf: () => ({ scopes: new Set<Scope>(['act']), isCallerBound: false }) }
  const server = createServer(handler({} as Hub, table, () => {}, tok, undefined, undefined, () => void told++))
  const socketPath = join(mkdtempSync(join(tmpdir(), 'dominusd-')), 'api.sock')
  await listening(server, socketPath)
  const send = (method: string, path: string) =>
    new Promise<number>((resolve, reject) => {
      const req = request({ socketPath, path, method, headers: { authorization: 'Bearer x' } }, res => res.resume().once('end', () => resolve(told)))
      req.on('error', reject)
      req.end()
    })
  try {
    assert.equal(await send('GET', '/v1/things'), 0)
    assert.equal(await send('POST', '/v1/refused'), 0)
    assert.equal(await send('POST', '/v1/dictation/sessions/d1/audio'), 0)
    assert.equal(await send('POST', '/v1/things'), 1)
    assert.equal(await send('POST', '/v1/failed'), 2, 'a failed action may have changed something')
    assert.equal(await send('POST', '/v1/slow'), 3)
    work.resolve({ isOk: true })
    await until(() => told === 4, 'told again once the work ended')
  } finally {
    await new Promise(r => server.close(r))
  }
})

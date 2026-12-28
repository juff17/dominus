import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { type Server, createServer, request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { logger } from '../core/log.ts'
import type { Scope, Tokens } from './auth.ts'
import { type Context, createContext } from './context.ts'
import { handler, inflight } from './dominusd.ts'
import { ok, route } from './http.ts'

const { listening, socketsBlocked }: { listening(server: Server, path: string): Promise<void>; socketsBlocked(): Promise<string | false> } = await import(new URL('../../tests/harness.mjs', import.meta.url).href)

test('a request whose client hung up counts as under way until its handler settles', { skip: await socketsBlocked() }, async () => {
  const requests = inflight()
  let finish = (): void => {}
  let entered = (): void => {}
  const inside = new Promise<void>(r => (entered = r))
  const slow = route('POST', '/v1/slow', 'act', async () => {
    entered()
    await new Promise<void>(r => (finish = r))
    return ok({ done: true })
  })
  const tok = { grantOf: () => ({ scopes: new Set(['act']), isCallerBound: false }), scopesOf: () => new Set(['act']) } as unknown as Tokens
  const server = createServer(handler({} as Context, [slow], () => {}, tok, undefined, requests))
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

test('a streaming reply leaves the in-flight count once it starts but still counts as an open stream, so a restart for new code needn’t wait for it and a waiting watcher keeps dominusd up', { skip: await socketsBlocked() }, async () => {
  const requests = inflight()
  const ctx = createContext(logger('dominusd'), () => [])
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
  const why = 'A reply that streams must leave the in-flight count once it starts, or a restart for new code waits for it forever. Its open stream is what keeps dominusd up.'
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

import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { type Server, createServer, request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { Tokens } from './auth.ts'
import type { Context } from './context.ts'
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
  const socketPath = join(mkdtempSync(join(tmpdir(), 'dominusd-')), 'api.sock')
  await listening(server, socketPath)
  try {
    const req = request({ socketPath, path: '/v1/slow', method: 'POST', headers: { authorization: 'Bearer x' } })
    req.on('error', () => {})
    req.end()
    await inside
    req.destroy()
    await new Promise(r => setTimeout(r, 50))
    let idle = false
    void requests.idle().then(() => (idle = true))
    await new Promise(r => setTimeout(r, 20))
    assert.equal(idle, false, 'the handler still runs')
    finish()
    await new Promise(r => setTimeout(r, 20))
    assert.equal(idle, true)
  } finally {
    await new Promise(r => server.close(r))
  }
})

// The tray command against a fake dominusd: a real HTTP server on a Unix
// socket in a temp folder, answering what each test says. The commands run
// in this process, with their own deps, so nothing starts a real dominusd.
//   node --test ghostty/tray/tray.test.ts

import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { type IncomingMessage, type ServerResponse, createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { call } from '../core/api.ts'
import { type Deps, main } from './tray.ts'

const TMP = mkdtempSync(join(tmpdir(), 'tray-api-'))
after(() => rmSync(TMP, { recursive: true, force: true }))

type Hit = { method: string; path: string; body: unknown }
type Answer = (h: Hit) => { status: number; body: unknown }

// A fake dominusd: each request is recorded and answered by `answer`.
async function fake(answer: Answer) {
  const sock = join(TMP, `api-${Math.random().toString(36).slice(2)}.sock`)
  const hits: Hit[] = []
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const parts: Buffer[] = []
    for await (const p of req) parts.push(p as Buffer)
    const text = Buffer.concat(parts).toString('utf8')
    const hit = { method: req.method ?? '', path: req.url ?? '', body: text ? JSON.parse(text) : undefined }
    hits.push(hit)
    const a = answer(hit)
    res.writeHead(a.status, { 'content-type': a.status === 200 ? 'application/json' : 'application/problem+json' })
    res.end(JSON.stringify(a.body))
  })
  await new Promise<void>(r => server.listen(sock, r))
  after(() => server.close())
  return { sock, hits }
}

function deps(sock: string, over: Partial<Deps> = {}) {
  const printed: unknown[] = []
  const d: Deps = {
    call: (method, path, body) => call(method, path, body, sock),
    ensure: async () => true,
    print: v => printed.push(v),
    stale: async () => ({ stale: 'from state.json' }),
    follow: () => {},
    ...over,
  }
  return { d, printed }
}

test('snapshot prints what GET /v1/tray answers', async () => {
  const tray = { at: 5, items: [{ id: 'a' }], settings: { count: 'needs' } }
  const { sock, hits } = await fake(() => ({ status: 200, body: tray }))
  const { d, printed } = deps(sock)
  assert.equal(await main(d, 'snapshot', []), 0)
  assert.deepEqual(hits.map(h => `${h.method} ${h.path}`), ['GET /v1/tray'])
  assert.deepEqual(printed, [tray])
})

test('snapshot prints the stale rows when dominusd won’t start, or answers with a problem', async () => {
  const { sock, hits } = await fake(() => ({ status: 500, body: { title: 'Something went wrong' } }))
  const down = deps(sock, { ensure: async () => false })
  assert.equal(await main(down.d, 'snapshot', []), 0)
  assert.deepEqual(down.printed, [{ stale: 'from state.json' }])
  assert.equal(hits.length, 0, 'not asked once it would not start')
  const broken = deps(sock)
  assert.equal(await main(broken.d, 'snapshot', []), 0)
  assert.deepEqual(broken.printed, [{ stale: 'from state.json' }])
})

test('act posts the button and prints the result in the widget’s words, raise and layout included', async () => {
  const { sock, hits } = await fake(() => ({ status: 200, body: { isOk: true, message: 'Opened', shouldRaise: true, layout: 'ghostty-2' } }))
  const { d, printed } = deps(sock)
  assert.equal(await main(d, 'act', ['go', 'a:1']), 0)
  assert.deepEqual(hits, [{ method: 'POST', path: '/v1/tray/act', body: { action: 'go', itemId: 'a:1' } }])
  assert.deepEqual(printed, [{ ok: true, message: 'Opened', raise: true, layout: 'ghostty-2' }])
})

test('a button dominusd turns down prints a result that failed, with the problem’s detail', async () => {
  const { sock } = await fake(() => ({ status: 422, body: { title: 'Invalid', detail: 'action must be one of allow, deny' } }))
  const { d, printed } = deps(sock)
  assert.equal(await main(d, 'act', ['nope', 'a:1']), 1)
  assert.equal(printed.length, 1)
  const r = printed[0] as { ok: boolean; message: string }
  assert.equal(r.ok, false)
  assert.match(r.message, /action must be one of allow, deny/)
})

test('hub posts /v1/layout/hub; a result without raise has none', async () => {
  const { sock, hits } = await fake(() => ({ status: 200, body: { isOk: false, message: 'No Ghostty window', shouldRaise: false } }))
  const { d, printed } = deps(sock)
  assert.equal(await main(d, 'hub', []), 0)
  assert.deepEqual(hits.map(h => `${h.method} ${h.path}`), ['POST /v1/layout/hub'])
  assert.deepEqual(printed, [{ ok: false, message: 'No Ghostty window' }])
})

test('seen posts the ids the widget drew', async () => {
  const { sock, hits } = await fake(() => ({ status: 200, body: { count: 2 } }))
  const { d } = deps(sock)
  assert.equal(await main(d, 'seen', ['a:1', 'b:2']), 0)
  assert.deepEqual(hits, [{ method: 'POST', path: '/v1/tray/seen', body: { itemIds: ['a:1', 'b:2'] } }])
})

test('act with nothing answering prints a result that failed, not a stack', async () => {
  const { d, printed } = deps(join(TMP, 'nobody.sock'))
  assert.equal(await main(d, 'act', ['go', 'a:1']), 1)
  assert.equal((printed[0] as { ok: boolean }).ok, false)
})

test('watch prints the tray again on each snapshot event', async () => {
  const { sock } = await fake(() => ({ status: 200, body: { at: 1, items: [] } }))
  let push: (e: { type: string }) => void = () => {}
  const { d, printed } = deps(sock, { follow: on => void (push = on) })
  assert.equal(await main(d, 'watch', []), 0)
  push({ type: 'connection' })
  push({ type: 'snapshot' })
  for (let i = 0; i < 50 && !printed.length; i++) await new Promise(r => setTimeout(r, 10))
  assert.deepEqual(printed, [{ at: 1, items: [] }])
})

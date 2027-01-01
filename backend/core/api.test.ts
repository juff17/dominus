import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { type Server, type ServerResponse, createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { type ApiEvent, call, events, heardLately } from './api.ts'
import { StartedBy, ensureApi } from './start.ts'

const { listening, socketsBlocked }: { listening(server: Server, path: string): Promise<void>; socketsBlocked(): Promise<string | false> } = await import(new URL('../../tests/harness.mjs', import.meta.url).href)
const sockets = { skip: await socketsBlocked() }

const TMP = mkdtempSync(join(tmpdir(), 'api-client-'))
after(() => rmSync(TMP, { recursive: true, force: true }))

const until = async (ok: () => boolean, ms = 3000) => {
  for (const end = Date.now() + ms; Date.now() < end; ) {
    if (ok()) return true
    await new Promise(r => setTimeout(r, 20))
  }
  return ok()
}

function fake(sock: string) {
  const streams: ServerResponse[] = []
  const server: Server = createServer((req, res) => {
    if (req.url === '/v1/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write(': dominusd\n\n')
      streams.push(res)
      return
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ path: req.url, method: req.method }))
  })
  const ready = listening(server, sock)
  const stop = () =>
    new Promise<void>(r => {
      for (const s of streams) s.destroy()
      server.close(() => r())
      server.closeAllConnections()
    })
  return { streams, ready, stop }
}

test('a socket that answered moments ago is up without asking its health', sockets, async () => {
  const sock = join(TMP, 'fresh.sock')
  let health = 0
  const server = createServer((req, res) => {
    if (req.url === '/v1/health') health++
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(req.url === '/bad' ? '{not json' : '{}')
  })
  await listening(server, sock)
  try {
    assert.equal((await call('GET', '/v1/todos', undefined, sock)).status, 200)
    assert.equal(await ensureApi(StartedBy.App, { socketPath: sock }), true)
    assert.equal(await ensureApi(StartedBy.App, { socketPath: sock }), true)
    assert.equal(health, 0)
    assert.deepEqual(await call('GET', '/bad', undefined, sock), { status: 200, type: 'application/json', body: '{not json' })
  } finally {
    await new Promise<void>(r => server.close(() => r()))
  }
})

const answers = (sock: string) => async () => {
  try {
    return (await call('GET', '/v1/health', undefined, sock)).status === 200
  } catch {
    return false
  }
}

test('call sends JSON and reads JSON back', sockets, async () => {
  const sock = join(TMP, 'call.sock')
  const f = fake(sock)
  await f.ready
  try {
    assert.deepEqual(await call('POST', '/v1/x', { a: 1 }, sock), { status: 200, type: 'application/json', body: { path: '/v1/x', method: 'POST' } })
  } finally {
    await f.stop()
  }
})

test('call sends bytes of their own type, and reads a picture or a video back as bytes', sockets, async () => {
  const sock = join(TMP, 'bytes.sock')
  let got = { type: '', bytes: 0 }
  const server = createServer((req, res) => {
    const parts: Buffer[] = []
    req.on('data', (d: Buffer) => parts.push(d))
    req.on('end', () => {
      got = { type: String(req.headers['content-type']), bytes: Buffer.concat(parts).length }
      res.writeHead(200, { 'content-type': req.url === '/video' ? 'video/mp4' : 'image/png' })
      res.end(Buffer.from([0x89, 0x50, 0x4e, 0x47]))
    })
  })
  await listening(server, sock)
  try {
    const r = await call('POST', '/v1/todos/images', undefined, sock, { raw: { bytes: new Uint8Array([1, 2, 3]), type: 'image/jpeg' } })
    assert.deepEqual(got, { type: 'image/jpeg', bytes: 3 })
    assert.equal(r.type, 'image/png')
    assert.deepEqual(r.body, new Uint8Array([0x89, 0x50, 0x4e, 0x47]))
    assert.deepEqual((await call('GET', '/video', undefined, sock)).body, new Uint8Array([0x89, 0x50, 0x4e, 0x47]))
  } finally {
    await new Promise<void>(r => server.close(() => r()))
  }
})

test('events: up, each event whole even split across writes, then down when it drops, and up again', sockets, async () => {
  const sock = join(TMP, 'events.sock')
  let f = fake(sock)
  await f.ready
  const seen: ApiEvent[] = []
  const stop = events(e => seen.push(e), sock, { ensure: answers(sock) })
  try {
    assert.ok(await until(() => f.streams.length === 1 && seen.length > 0))
    assert.deepEqual(seen, [{ type: 'connection', data: { isUp: true } }])
    f.streams[0].write('event: snapshot\ndata: {"at":')
    f.streams[0].write('1}\n\nevent: actionResult\ndata: {"actionId":"a"}\n\n: beat\n\n')
    assert.ok(await until(() => seen.length === 3))
    assert.deepEqual(seen.slice(1), [
      { type: 'snapshot', data: { at: 1 } },
      { type: 'actionResult', data: { actionId: 'a' } },
    ])
    await f.stop()
    assert.ok(await until(() => seen.some(e => e.type === 'connection' && !(e.data as { isUp: boolean }).isUp)))
    f = fake(sock)
    await f.ready
    const ups = () => seen.filter(e => e.type === 'connection' && (e.data as { isUp: boolean }).isUp).length
    assert.ok(await until(() => ups() === 2, 5000), 'connected again')
  } finally {
    stop()
    await f.stop()
  }
})

test('events: a stream that held is opened again at once, after asking whether the backend is still there, and one that never held waits first', sockets, async () => {
  const sock = join(TMP, 'again.sock')
  const f = fake(sock)
  await f.ready
  const dropped = async (steadyMs: number) => {
    const n = f.streams.length
    const isTrusted: boolean[] = []
    const down = Promise.withResolvers<void>()
    const ensure = () => {
      isTrusted.push(heardLately(sock))
      return answers(sock)()
    }
    const stop = events(e => void ((e.data as { isUp: boolean }).isUp || down.resolve()), sock, { ensure, steadyMs })
    try {
      assert.ok(await until(() => f.streams.length === n + 1))
      f.streams[n].destroy()
      await down.promise
      await new Promise(r => setImmediate(r))
      const isTriedAtOnce = isTrusted.length === 2
      assert.ok(await until(() => f.streams.length === n + 2, 10_000), 'connected again')
      return { isTriedAtOnce, isTrusted: isTrusted[1] }
    } finally {
      stop()
    }
  }
  try {
    assert.deepEqual(await dropped(0), { isTriedAtOnce: true, isTrusted: false })
    assert.equal((await dropped(60_000)).isTriedAtOnce, false)
  } finally {
    await f.stop()
  }
})

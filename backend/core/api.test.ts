// The API client against a fake dominusd on a Unix socket in a temp folder.
// Safety: events() is handed an `ensure` that only asks, so nothing starts
// a real dominusd but the last test, which starts it from a child process
// whose environment is a sandbox (its own runtime and Claude folders,
// private tmux socket names and a tmux stub first on PATH), and checks the
// dominusd it stops is the sandbox's, from /proc/<pid>/environ.
//   node --test backend/core/api.test.ts

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { type Server, type ServerResponse, createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { type ApiEvent, call, ensureApi, events, failedFile, retryAfter } from './api.ts'

const TMP = mkdtempSync(join(tmpdir(), 'api-client-'))
after(() => rmSync(TMP, { recursive: true, force: true }))

const until = async (ok: () => boolean, ms = 3000) => {
  for (const end = Date.now() + ms; Date.now() < end; ) {
    if (ok()) return true
    await new Promise(r => setTimeout(r, 20))
  }
  return ok()
}

// A fake dominusd: /v1/health answers, /v1/events holds each stream open in
// `streams` for the test to write to.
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
  const ready = new Promise<void>(r => server.listen(sock, r))
  const stop = () =>
    new Promise<void>(r => {
      for (const s of streams) s.destroy()
      server.close(() => r())
      server.closeAllConnections()
    })
  return { streams, ready, stop }
}

// Never with a socket that's down: ensureApi would start the real dominusd.
test('a socket that answered moments ago is up without asking its health', async () => {
  const sock = join(TMP, 'fresh.sock')
  let health = 0
  const server = createServer((req, res) => {
    if (req.url === '/v1/health') health++
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(req.url === '/bad' ? '{not json' : '{}')
  })
  await new Promise<void>(r => server.listen(sock, r))
  try {
    assert.equal((await call('GET', '/v1/todos', undefined, sock)).status, 200)
    assert.equal(await ensureApi(sock), true)
    assert.equal(await ensureApi(sock), true)
    assert.equal(health, 0)
    // A body that says JSON and isn't: the text, not a call that never settles.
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

test('call sends JSON and reads JSON back', async () => {
  const sock = join(TMP, 'call.sock')
  const f = fake(sock)
  await f.ready
  try {
    assert.deepEqual(await call('POST', '/v1/x', { a: 1 }, sock), { status: 200, type: 'application/json', body: { path: '/v1/x', method: 'POST' } })
  } finally {
    await f.stop()
  }
})

// The desktop app's uploads and pictures go through the same call.
test('call sends bytes of their own type, and reads a picture back as bytes', async () => {
  const sock = join(TMP, 'bytes.sock')
  let got = { type: '', bytes: 0 }
  const server = createServer((req, res) => {
    const parts: Buffer[] = []
    req.on('data', (d: Buffer) => parts.push(d))
    req.on('end', () => {
      got = { type: String(req.headers['content-type']), bytes: Buffer.concat(parts).length }
      res.writeHead(200, { 'content-type': 'image/png' })
      res.end(Buffer.from([0x89, 0x50, 0x4e, 0x47]))
    })
  })
  await new Promise<void>(r => server.listen(sock, r))
  try {
    const r = await call('POST', '/v1/todos/images', undefined, sock, { raw: { bytes: new Uint8Array([1, 2, 3]), type: 'image/jpeg' } })
    assert.deepEqual(got, { type: 'image/jpeg', bytes: 3 })
    assert.equal(r.type, 'image/png')
    assert.deepEqual(r.body, new Uint8Array([0x89, 0x50, 0x4e, 0x47]))
  } finally {
    await new Promise<void>(r => server.close(() => r()))
  }
})

// Nothing answers and the dominusd named isn't there: no start, and no wait.
test('a dominusd that is missing is not started, and says so at once', async () => {
  const started = Date.now()
  assert.equal(await ensureApi(join(TMP, 'nobody.sock'), 5000, join(TMP, 'no-such-dominusd')), false)
  assert.ok(Date.now() - started < 1000)
})

// The tray is a new process each poll, so the wait between starts lives in a
// file beside the socket, which a fresh process reads too.
test('a failed start waits longer each time in a row, from a record every process shares, cleared once it answers', async () => {
  assert.deepEqual([1, 2, 3, 4, 9].map(retryAfter), [10_000, 20_000, 40_000, 60_000, 60_000])
  const sock = join(TMP, 'backoff.sock')
  const record = () => JSON.parse(readFileSync(failedFile(sock), 'utf8'))
  assert.equal(await ensureApi(sock, 200, join(TMP, 'no-such-dominusd')), false)
  assert.equal(record().n, 1)
  // Two in a row, the last 15 s ago: the next waits 20 s, so nothing starts.
  writeFileSync(failedFile(sock), JSON.stringify({ n: 2, at: Date.now() - 15_000 }))
  const started = Date.now()
  assert.equal(await ensureApi(sock, 2000, '/bin/true'), false)
  assert.ok(Date.now() - started < 1000, 'no wait for a start that was never made')
  assert.equal(record().n, 2)
  // 25 s ago: it starts one (that never answers) and counts it.
  writeFileSync(failedFile(sock), JSON.stringify({ n: 2, at: Date.now() - 25_000 }))
  assert.equal(await ensureApi(sock, 200, '/bin/true'), false)
  assert.equal(record().n, 3)
  // A record from the future (the clock stepped back) holds nothing back.
  writeFileSync(failedFile(sock), JSON.stringify({ n: 3, at: Date.now() + 600_000 }))
  const blocked = Date.now()
  assert.equal(await ensureApi(sock, 200, '/bin/true'), false)
  assert.ok(Date.now() - blocked >= 150, 'it tried')
  assert.equal(record().n, 4)
  const f = fake(sock)
  await f.ready
  try {
    assert.equal(await ensureApi(sock), true)
    assert.equal(existsSync(failedFile(sock)), false)
  } finally {
    await f.stop()
  }
})

test('events: up, each event whole even split across writes, then down when it drops, and up again', async () => {
  const sock = join(TMP, 'events.sock')
  let f = fake(sock)
  await f.ready
  const seen: ApiEvent[] = []
  const stop = events(e => seen.push(e), sock, answers(sock))
  try {
    assert.ok(await until(() => f.streams.length === 1))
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
    assert.ok(await until(() => f.streams.length === 1, 5000), 'connected again')
    assert.deepEqual(seen.at(-1), { type: 'connection', data: { isUp: true } })
  } finally {
    stop()
    await f.stop()
  }
})

// The real thing, once: a client in a sandboxed child process starts the
// real dominusd, which inherits the sandbox, answers, and writes its first
// state there.
const API = join(fileURLToPath(new URL('.', import.meta.url)), 'api.ts')

function sandbox() {
  const root = mkdtempSync(join(tmpdir(), 'api-start-'))
  const bin = join(root, 'bin')
  for (const d of ['bin', 'runtime', 'claude', 'state']) mkdirSync(join(root, d))
  writeFileSync(join(bin, 'tmux'), `#!/bin/sh\necho "$@" >> ${join(root, 'tmux.calls')}\n`, { mode: 0o755 })
  const env = {
    PATH: `${bin}:${process.env.PATH}`,
    HOME: root,
    XDG_RUNTIME_DIR: join(root, 'runtime'),
    XDG_STATE_HOME: join(root, 'state'),
    XDG_CACHE_HOME: join(root, 'cache'),
    CLAUDE_CONFIG_DIR: join(root, 'claude'),
    AGENT_HUB_SETTINGS: join(root, 'state', 'settings.json'),
    AGENT_HUB_LOG_DIR: join(root, 'logs'),
    AGENT_HUB_TABS_SOCKET: `api-test-tabs-${process.pid}`,
    GHOSTTY_LAYOUT_SOCKET: `api-test-layout-${process.pid}`,
  }
  return { root, env, run: join(root, 'runtime', 'agent-hub') }
}

const environ = (pid: number): string[] => {
  try {
    return readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0')
  } catch {
    return []
  }
}

test('a client with no dominusd running starts the real one, which runs in its environment', { timeout: 30_000 }, async () => {
  const b = sandbox()
  let pid = 0
  try {
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', 'const c = await import(process.argv[1]); process.exit((await c.ensureApi(undefined, 15000)) ? 0 : 3)', API], {
      env: b.env,
      encoding: 'utf8',
      timeout: 20_000,
    })
    assert.equal(r.status, 0, `ensureApi: ${r.status} ${r.stderr}`)
    pid = Number(readFileSync(join(b.run, 'dominusd.pid'), 'utf8'))
    assert.ok(pid > 0, 'dominusd took the pid file')
    assert.ok(environ(pid).includes(`XDG_RUNTIME_DIR=${b.env.XDG_RUNTIME_DIR}`))
    assert.ok(environ(pid).includes(`CLAUDE_CONFIG_DIR=${b.env.CLAUDE_CONFIG_DIR}`))
    assert.ok(await until(() => existsSync(join(b.root, 'tmux.calls')), 5000))
    for (const c of readFileSync(join(b.root, 'tmux.calls'), 'utf8').split('\n').filter(Boolean)) assert.match(c, /^-L api-test-(tabs|layout)-\d+ /)
  } finally {
    if (pid && environ(pid).includes(`XDG_RUNTIME_DIR=${b.env.XDG_RUNTIME_DIR}`)) {
      process.kill(pid, 'SIGTERM')
      await until(() => environ(pid).length === 0, 5000)
    }
    rmSync(b.root, { recursive: true, force: true })
  }
})

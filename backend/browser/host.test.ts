import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { Pipe } from './chromium.ts'
import { readRecord, startHost, sweep } from './host.ts'
import { type Ws, framed } from './ws.ts'

const ID = 'aaaaaaaaaaaaaaaa'

function fakeChromium(failSandbox = false) {
  const launches: boolean[] = []
  const launch = (_exe: string, _profile: string, isSandboxed: boolean): Pipe => {
    launches.push(isSandboxed)
    const onMessage: ((t: string) => void)[] = []
    const onExit: ((c: number | null, e: string) => void)[] = []
    let dead = false
    const die = (code: number | null, stderr: string) => {
      if (dead) return
      dead = true
      for (const fn of onExit) fn(code, stderr)
    }
    if (failSandbox && isSandboxed) setImmediate(() => die(1, 'FATAL:zygote_host_impl_linux.cc No usable sandbox!'))
    return {
      pid: 4242,
      send: text => {
        const m = JSON.parse(text)
        if (dead) return
        const result = m.method === 'Browser.getVersion' ? { product: 'Fake/1' } : m.method === 'Target.getTargets' ? { targetInfos: [] } : {}
        setImmediate(() => {
          for (const fn of onMessage) fn(JSON.stringify({ id: m.id, result }))
        })
      },
      onMessage: fn => void onMessage.push(fn),
      onExit: fn => void onExit.push(fn),
      kill: () => setImmediate(() => die(null, '')),
    }
  }
  return { launch, launches }
}

const dirs = () => {
  const root = mkdtempSync(join(tmpdir(), 'browser-host-'))
  return { root, sockets: join(root, 'run'), profiles: join(root, 'state') }
}

function connect(socket: string, path = '/cdp'): Promise<{ status: number; ws?: Ws; body?: string }> {
  return new Promise((resolve, reject) => {
    const req = request({ socketPath: socket, path, headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': randomBytes(16).toString('base64') } })
    req.on('upgrade', (_res, sock, head) => resolve({ status: 101, ws: framed(sock, head, false) }))
    req.on('response', res => {
      let body = ''
      res.on('data', b => (body += b))
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }))
    })
    req.on('error', reject)
    req.end()
  })
}

function get(socket: string, path: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request({ socketPath: socket, path }, res => {
      let body = ''
      res.on('data', b => (body += b))
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }))
    })
    req.on('error', reject)
    req.end()
  })
}

const answer = (ws: Ws, msg: object): Promise<Record<string, unknown>> =>
  new Promise(resolve => {
    ws.onMessage(t => resolve(JSON.parse(t)))
    ws.send(JSON.stringify(msg))
  })

test('the host records itself, starts Chromium only when Playwright connects, and lets one Playwright in at a time', async t => {
  const d = dirs()
  t.after(() => rmSync(d.root, { recursive: true, force: true }))
  const fake = fakeChromium()
  const host = await startHost({ id: ID, caller: 777, sockets: d.sockets, profiles: d.profiles, findExe: () => '/fake/chrome', launch: fake.launch })
  assert.equal(statSync(host.socket).mode & 0o777, 0o600)
  assert.equal(statSync(d.sockets).mode & 0o777, 0o700)
  const record = readRecord(readFileSync(join(d.sockets, `${ID}.json`), 'utf8'))
  assert.equal(record?.caller, 777)
  assert.equal(record?.host, process.pid)
  assert.equal(record?.socket, host.socket)
  assert.deepEqual(JSON.parse((await get(host.socket, '/state')).body).isRunning, false)
  assert.deepEqual(fake.launches, [], 'watching or asking starts nothing')

  const first = await connect(host.socket)
  assert.equal(first.status, 101)
  assert.deepEqual(fake.launches, [true], 'started in the sandbox')
  assert.deepEqual(await answer(first.ws!, { id: 1, method: 'Browser.getVersion' }), { id: 1, result: { product: 'Fake/1' } })
  const second = await connect(host.socket)
  assert.equal(second.status, 409)
  assert.equal(JSON.parse((await get(host.socket, '/state')).body).isRunning, true)

  await host.close()
  for (const p of [host.socket, join(d.sockets, `${ID}.json`), join(d.profiles, ID)]) assert.ok(!existsSync(p), `${p} removed`)
})

test('Chromium that has no usable sandbox starts again without it; none found is a 503 Playwright can show', async t => {
  const d = dirs()
  t.after(() => rmSync(d.root, { recursive: true, force: true }))
  const fake = fakeChromium(true)
  const host = await startHost({ id: ID, caller: 1, sockets: d.sockets, profiles: d.profiles, findExe: () => '/fake/chrome', launch: fake.launch })
  const c = await connect(host.socket)
  assert.equal(c.status, 101)
  assert.deepEqual(fake.launches, [true, false])
  c.ws?.close()
  await host.close()

  const none = await startHost({ id: 'bbbbbbbbbbbbbbbb', caller: 1, sockets: d.sockets, profiles: d.profiles, findExe: () => null })
  const r = await connect(none.socket)
  assert.equal(r.status, 503)
  assert.match(r.body ?? '', /no Chrome or Chromium/)
  await none.close()
})

test('the host takes only well-formed input and tab picks', async t => {
  const d = dirs()
  t.after(() => rmSync(d.root, { recursive: true, force: true }))
  const host = await startHost({ id: ID, caller: 1, sockets: d.sockets, profiles: d.profiles, findExe: () => null })
  const post = (path: string, body: string): Promise<number> =>
    new Promise((resolve, reject) => {
      const req = request({ socketPath: host.socket, path, method: 'POST', headers: { 'content-type': 'application/json' } }, res => {
        res.resume()
        resolve(res.statusCode ?? 0)
      })
      req.on('error', reject)
      req.end(body)
    })
  assert.equal(await post('/input', JSON.stringify({ type: 'mouse', action: 'down', x: 10, y: 20, button: 'left' })), 204)
  assert.equal(await post('/input', JSON.stringify({ type: 'mouse', action: 'explode', x: 10, y: 20 })), 400)
  assert.equal(await post('/input', 'not json'), 400)
  assert.equal(await post('/tab', JSON.stringify({ tab: null })), 204)
  assert.equal(await post('/tab', JSON.stringify({ tab: 7 })), 400)
  assert.equal((await get(host.socket, '/nowhere')).status, 404)
  await host.close()
})

test('a sweep removes what hosts that died left, and keeps what live ones hold', t => {
  const d = dirs()
  t.after(() => rmSync(d.root, { recursive: true, force: true }))
  mkdirSync(d.sockets, { recursive: true })
  const live = '1111111111111111'
  const dead = '2222222222222222'
  for (const [id, host] of [
    [live, 100],
    [dead, 200],
  ] as const) {
    writeFileSync(join(d.sockets, `${id}.json`), JSON.stringify({ id, caller: 1, host, socket: join(d.sockets, `${id}.sock`), at: 1 }))
    mkdirSync(join(d.profiles, id), { recursive: true })
  }
  mkdirSync(join(d.profiles, '3333333333333333'), { recursive: true })
  mkdirSync(join(d.profiles, 'not-an-id'), { recursive: true })
  const gone = sweep(d.sockets, d.profiles, pid => pid === 100)
  assert.deepEqual(gone.sort(), [dead, '3333333333333333'])
  assert.ok(existsSync(join(d.profiles, live)) && existsSync(join(d.sockets, `${live}.json`)))
  assert.ok(!existsSync(join(d.profiles, dead)) && !existsSync(join(d.sockets, `${dead}.json`)))
  assert.ok(existsSync(join(d.profiles, 'not-an-id')), 'only browser ids are touched')
})

test('a record is read only when every field has its type', () => {
  assert.equal(readRecord('{"id":"aaaaaaaaaaaaaaaa","caller":1,"host":2,"socket":"/s","at":3}')?.host, 2)
  for (const bad of ['{}', 'nope', '{"id":"../x","caller":1,"host":2,"socket":"/s","at":3}', '{"id":"aaaaaaaaaaaaaaaa","caller":"1","host":2,"socket":"/s","at":3}']) assert.equal(readRecord(bad), null, bad)
})

test('a Playwright that drops while Chromium is still starting leaves the host running', async t => {
  const d = dirs()
  t.after(() => rmSync(d.root, { recursive: true, force: true }))
  const silent = (): Pipe => {
    const onExit: ((c: number | null, e: string) => void)[] = []
    return { pid: 1, send: () => {}, onMessage: () => {}, onExit: fn => void onExit.push(fn), kill: () => setImmediate(() => onExit.forEach(fn => fn(null, ''))) }
  }
  const host = await startHost({ id: ID, caller: 1, sockets: d.sockets, profiles: d.profiles, findExe: () => '/fake/chrome', launch: silent, readyMs: 150 })
  await new Promise<void>((resolve, reject) => {
    const req = request({ socketPath: host.socket, path: '/cdp', headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': randomBytes(16).toString('base64') } })
    req.on('socket', s => setTimeout(() => (s.destroy(), resolve()), 30))
    req.on('error', () => {})
    req.on('upgrade', () => reject(new Error('it should not have started')))
    req.end()
  })
  await new Promise(r => setTimeout(r, 400))
  assert.equal((await get(host.socket, '/state')).status, 200, 'still answering')
  await host.close()
})

test('a second host for a browser id another live host holds is refused, and leaves that host its files', async t => {
  const d = dirs()
  t.after(() => rmSync(d.root, { recursive: true, force: true }))
  mkdirSync(d.sockets, { recursive: true })
  const record = join(d.sockets, `${ID}.json`)
  writeFileSync(record, JSON.stringify({ id: ID, caller: 5, host: 999_999, socket: join(d.sockets, `${ID}.sock`), at: 1 }))
  await assert.rejects(startHost({ id: ID, caller: 6, sockets: d.sockets, profiles: d.profiles, findExe: () => null, alive: pid => pid === 999_999 }), /already hosted by pid 999999/)
  assert.equal(readRecord(readFileSync(record, 'utf8'))?.caller, 5)

  const host = await startHost({ id: ID, caller: 6, sockets: d.sockets, profiles: d.profiles, findExe: () => null, alive: pid => pid === process.pid })
  writeFileSync(record, JSON.stringify({ id: ID, caller: 7, host: 999_998, socket: host.socket, at: 2 }))
  await host.close()
  assert.ok(existsSync(record), 'a record that is no longer this host’s is left alone')
})

test('a paste of 10,000 characters that are 3 bytes each is taken', async t => {
  const d = dirs()
  t.after(() => rmSync(d.root, { recursive: true, force: true }))
  const host = await startHost({ id: ID, caller: 1, sockets: d.sockets, profiles: d.profiles, findExe: () => null })
  const status = await new Promise<number>((resolve, reject) => {
    const req = request({ socketPath: host.socket, path: '/input', method: 'POST' }, res => {
      res.resume()
      resolve(res.statusCode ?? 0)
    })
    req.on('error', reject)
    req.end(JSON.stringify({ type: 'text', text: '字'.repeat(10_000) }))
  })
  assert.equal(status, 204)
  await host.close()
})

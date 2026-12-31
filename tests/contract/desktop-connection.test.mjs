import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { until } from '../e2e/ask.mjs'
import { box } from '../fuzz/box.mjs'
import { fromDesktop } from '../fuzz/desktop.mjs'
import '../fuzz/stubs/register.mjs'

const b = box()
Object.assign(process.env, b.env, { DOMINUS_DEV: '', NODE_OPTIONS: '', DOMINUS_REPO: join(b.env.DOMINUS_HOME, 'current') })
globalThis.fetch = async () => new Response('', { status: 404 })
const { API_NUMBER } = await import('../../backend/core/build.ts')
const sock = join(b.env.XDG_RUNTIME_DIR, 'agent-hub', 'api.sock')
mkdirSync(join(sock, '..'), { recursive: true })

const json = { 'content-type': 'application/json' }
let isRefusing = true
let failed = 0
let isStreaming = false
const server = createServer((req, res) => {
  if (req.url?.startsWith('/v1/events')) {
    if (isRefusing) res.writeHead(503, json).end(JSON.stringify({ title: 'Dominus can’t open your data', detail: 'The disk is full' }))
    else {
      isStreaming = true
      res.writeHead(200, { 'content-type': 'text/event-stream' }).write(': up\n\n')
    }
  } else if (!isStreaming || failed) res.writeHead(200, json).end(JSON.stringify({ build: '1.2.3', version: String(API_NUMBER), code: '' }))
  else {
    failed++
    res.writeHead(500, json).end('{}')
  }
})
await new Promise(done => server.listen(sock, () => done(undefined)))
const { app, seen } = await import('../fuzz/stubs/electron.mjs')
await fromDesktop('main/main.ts')
after(() => {
  app.emit('will-quit')
  server.closeAllConnections()
  server.close()
  b.cleanup()
})
const warning = () => seen.handlers.get('app:notices')().warning

test('a banner over a backend that works again goes, also when the first check of its version fails', { timeout: 40_000 }, async () => {
  await until('the reason in a banner', () => warning()?.why === 'refused')
  assert.match(warning().daemon, /The disk is full/)
  isRefusing = false
  await until('the first check', () => failed === 1)
  await until('the banner to go', () => warning() === null)
})

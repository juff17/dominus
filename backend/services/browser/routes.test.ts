import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

import type { Agent } from '../../agents/classify.ts'
import { logger } from '../../core/log.ts'
import { fakeChrome } from '../../../tests/fixtures/fake-chrome.ts'
import { Problem, type Request } from '../../server/http.ts'
import { browsers } from './hub.ts'
import { sessionBrowsers } from './routes.ts'

const root = mkdtempSync(join(tmpdir(), 'brd-'))
after(() => rmSync(root, { recursive: true, force: true }))

const ID = 'c'.repeat(32)
const log = logger('test')
const agents: Record<string, Partial<Agent>> = { with: { jobId: 'j1' }, without: { jobId: 'j2' } }

function world() {
  const hub = browsers({ dir: root, log, find: () => '/usr/bin/chrome', launch: () => fakeChrome().chrome })
  const d = sessionBrowsers({ log, agent: id => agents[id] as Agent | undefined, hold: () => () => {} }, { hub, idOf: job => (job === 'j1' ? ID : '') })
  const post = (agentId: string, events: unknown) =>
    Promise.resolve().then(() => d.routes[1].handler({ params: { agentId }, query: new URLSearchParams(), headers: {}, caller: null, body: async () => ({ events }) } as unknown as Request))
  return { d, post }
}

const refused = (status: number) => (err: unknown) => err instanceof Problem && err.status === status

test('only an agent with a browser of its own takes input, and only input it knows', async () => {
  const w = world()
  await assert.rejects(w.post('nobody', []), refused(404))
  await assert.rejects(w.post('without', []), refused(404))
  await assert.rejects(w.post('with', 'reload'), refused(422))
  await assert.rejects(w.post('with', [{ type: 'evaluate' }]), refused(422))
  assert.equal((await w.post('with', [{ type: 'reload' }])).status, 204)
  w.d.close()
})

test('the socket takes only a browser id’s websocket, and nothing a web page sends', async () => {
  const w = world()
  const server = w.d.server()
  const path = join(root, 's')
  await new Promise<void>(resolve => server.listen(path, resolve))
  const ask = (url: string, more: Record<string, string> = {}) =>
    new Promise<number>((resolve, reject) => {
      const req = request({ socketPath: path, path: url, headers: { connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': Buffer.from('a test nonce 16b').toString('base64'), ...more } })
      req.on('upgrade', (res, socket) => {
        socket.destroy()
        resolve(res.statusCode ?? 0)
      })
      req.on('response', res => {
        res.resume()
        resolve(res.statusCode ?? 0)
      })
      req.on('error', reject)
      req.end()
    })
  assert.equal(await ask('/cdp/short'), 403)
  assert.equal(await ask(`/cdp/${ID}`, { origin: 'http://evil.example' }), 403)
  assert.equal(await ask(`/cdp/${ID}`), 101)
  w.d.close()
  server.close()
})

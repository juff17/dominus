import assert from 'node:assert/strict'
import { renameSync, rmSync } from 'node:fs'
import { createServer, request } from 'node:http'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { client } from '../../tests/e2e/world.mjs'
import { launch, until } from './harness.mjs'

let t
let older

async function olderBackend(sock) {
  const real = `${sock}.real`
  const asked = []
  renameSync(sock, real)
  const server = createServer((req, res) => {
    const isStream = req.url.startsWith('/v1/events')
    if (!isStream) asked.push(`${req.method} ${req.url.split('?')[0]}`)
    const to = request({ socketPath: real, method: req.method, path: isStream ? '/v1/events' : req.url, headers: req.headers }, from => {
      if (req.url !== '/v1/snapshot') return void from.pipe(res.writeHead(from.statusCode, from.headers))
      const parts = []
      from.on('data', part => parts.push(part)).on('end', () => {
        const { run: _run, seq: _seq, ...snap } = JSON.parse(Buffer.concat(parts).toString())
        res.writeHead(from.statusCode, { 'content-type': 'application/json' }).end(JSON.stringify(snap))
      })
    })
    to.on('error', () => res.destroy())
    res.on('close', () => to.destroy())
    req.pipe(to)
  })
  await new Promise(done => server.listen(sock, done))
  return {
    asked,
    real: client(real),
    replace: async meanwhile => {
      server.closeAllConnections()
      await new Promise(done => server.close(done))
      await meanwhile()
      rmSync(sock, { force: true })
      renameSync(real, sock)
    },
  }
}

before(async () => {
  t = await launch({
    begin: async w => void (older = await olderBackend(w.sock)),
  })
  t.page.setDefaultTimeout(10_000)
})
after(async () => {
  await t?.close()
})

test('beside an older backend, what the app asks goes out in that backend’s words', async () => {
  await t.nav('board')
  await t.page.locator('main [data-agent=s-done]').first().click()
  await until('the reply marked as read', () => older.asked.some(a => a.includes('/s-done/')))
  assert.ok(older.asked.includes('POST /v1/agents/s-done/seen'), older.asked.join())
  assert.ok(!older.asked.some(a => a.endsWith('/marks')))
})

test('what changes at an older backend shows from its whole states', async () => {
  await t.nav('todo')
  await t.page.locator('[data-todo]').first().waitFor()
  const { status } = await older.real.post('/v1/todos', { title: 'Added at the older one', folder: join(t.w.root, 'projects', 'web') })
  assert.equal(status, 201)
  await t.page.locator('[data-todo]').filter({ hasText: 'Added at the older one' }).waitFor()
})

test('when a newer backend takes its place, what is on screen is read again', async () => {
  await t.nav('todo')
  await t.page.locator('[data-todo]').first().waitFor()
  await older.replace(async () => {
    const { body } = await older.real.post('/v1/todos', { title: 'Added while no backend was heard', folder: join(t.w.root, 'projects', 'web') })
    assert.ok(body.id)
    await until('a later state', async () => (await older.real.get('/v1/snapshot')).body.seq > 1)
  })
  await t.page.locator('[data-todo]').filter({ hasText: 'Added while no backend was heard' }).waitFor()
})

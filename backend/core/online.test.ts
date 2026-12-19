import assert from 'node:assert/strict'
import { once } from 'node:events'
import { type AddressInfo, createServer } from 'node:net'
import { test } from 'node:test'

import { apiAddress, isOnline } from './online.ts'

test('the address tried is the one Claude Code talks to', () => {
  assert.deepEqual(apiAddress({}), { host: 'api.anthropic.com', port: 443 })
  assert.deepEqual(apiAddress({ ANTHROPIC_BASE_URL: 'http://gateway.local/v1' }), { host: 'gateway.local', port: 80 })
  assert.deepEqual(apiAddress({ ANTHROPIC_BASE_URL: 'https://x.test', HTTPS_PROXY: 'http://[::1]:3128' }), { host: '::1', port: 3128 })
  assert.deepEqual(apiAddress({ ANTHROPIC_BASE_URL: 'not a url' }), { host: 'api.anthropic.com', port: 443 })
})

test('online means something answers there', async () => {
  const server = createServer(s => s.destroy()).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address() as AddressInfo
  assert.equal(await isOnline({ host: '127.0.0.1', port }), true)
  server.close()
  await once(server, 'close')
  assert.equal(await isOnline({ host: '127.0.0.1', port }), false)
})

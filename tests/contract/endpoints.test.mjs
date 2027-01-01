import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import * as z from 'zod'
import { APIS } from '../../backend/daemon/apis.ts'
import { CONF, failure } from '../harness.mjs'
import { DEPENDS_ON } from './reads.mjs'

const RAW = {
  'daemon/mcp-sessions.ts': 'reads the pid the caller’s header names, before any agent is known',
  'daemon/own-routes.ts': 'gives a new token only scopes its caller holds',
  'daemon/old/routes.ts': 'turns a request for an old address into one for the new, and goes with those addresses',
}
const WEB = {
  'core/api.ts': 'the client, which sends requests',
  'daemon/dominusd.ts': 'the server itself, with the event stream',
  'daemon/refuse.ts': 'the server when the data can’t be opened, which says why to every request',
  'mcp/http.ts': 'the MCP server',
  'server/http.ts': 'reads a request and sends a reply, streams and files included',
  'services/browser/routes.ts': 'the browser’s own socket, which an agent’s Playwright connects to',
  'services/browser/socket.ts': 'the WebSocket on that socket',
}

const files = readdirSync(CONF, { recursive: true, encoding: 'utf8' }).filter(f => f.endsWith('.ts') && !f.endsWith('.test.ts') && !f.startsWith('dist/'))
const using = pattern => files.filter(f => pattern.test(readFileSync(join(CONF, f), 'utf8'))).sort()
const endpoints = APIS.flatMap(Object.entries)

test('endpoint code never touches the raw web request or response', () => {
  assert.deepEqual(using(/\bservingRaw\b/).filter(f => f !== 'server/serve.ts'), Object.keys(RAW).sort(), failure('Serve endpoints with serving() from backend/server/serve.ts, whose handler gets the checked params, query, body and caller. servingRaw also hands over the request: use it only for one of these reasons, and add yours here.', Object.entries(RAW).map(([f, why]) => `${f} ${why}`)))
  assert.deepEqual(using(/\b(?:IncomingMessage|ServerResponse)\b|from 'node:http'/), Object.keys(WEB).sort(), failure('Only these files handle web requests. A handler gives its reply as data: json, bytes or a stream.', Object.entries(WEB).map(([f, why]) => `${f} is ${why}`)))
  assert.deepEqual(using(/\broute\(/).filter(f => !f.startsWith('server/')), [], 'Describe an endpoint in its module’s api.ts and serve it with serving(), not with route()')
})

test('no endpoint checks a permission itself', () => {
  const bad = using(/\b(?:scopes\.has|BOUND_ROUTES|callerOf|grantOf|scopesOf)\b/).filter(f => f.startsWith('services/'))
  assert.deepEqual(bad, [], failure('Permissions are checked in one place, before the handler runs: backend/daemon/dominusd.ts, with the lists in backend/server/auth.ts.', bad))
})

test('an endpoint’s description is plain data', () => {
  const plain = v => v === null || ['string', 'number', 'boolean'].includes(typeof v) || v instanceof z.ZodType || (Array.isArray(v) ? v.every(plain) : Object.getPrototypeOf(v) === Object.prototype && Object.values(v).every(plain))
  assert.deepEqual(endpoints.filter(([, e]) => !plain(e)).map(([name]) => name), [])
})

test('every read says what it depends on, and no write does', () => {
  const isRead = name => name.startsWith('GET ')
  const bad = endpoints.filter(([name, e]) => !e.useInstead && isRead(name) !== Array.isArray(e.dependsOn)).map(([name]) => name)
  assert.deepEqual(bad, [], failure('Give each GET a dependsOn with the topics from backend/server/topics.ts whose change makes it out of date, or [] when nothing can tell. The app reads it again only then.', bad))
})

test('what each read depends on is the pinned list', () => {
  const now = Object.fromEntries(endpoints.filter(([name, e]) => name.startsWith('GET ') && !e.useInstead).map(([name, e]) => [name, e.dependsOn]))
  assert.deepEqual(now, DEPENDS_ON, 'What a read depends on changed. Left out, the app keeps old data on screen. If it is meant, change tests/contract/reads.mjs by hand')
})

test('a read that depends on one item names it by a value in its own path', () => {
  const bad = endpoints.flatMap(([name, e]) => (e.dependsOn ?? []).filter(d => d.includes('/') && !name.includes(d.split('/')[1])).map(d => `${name}: ${d}`))
  assert.deepEqual(bad, [])
})

test('an old address needs the same permission as the one that took its place', () => {
  const scopes = new Map(endpoints.map(([name, e]) => [name, e.scope]))
  assert.deepEqual(endpoints.filter(([, e]) => e.useInstead && scopes.get(e.useInstead) !== e.scope).map(([name, e]) => `${name}: ${e.scope}, ${e.useInstead}: ${scopes.get(e.useInstead)}`), [])
})

test('an old address names a new one that exists and isn’t old itself', () => {
  const now = new Set(endpoints.filter(([, e]) => !e.useInstead).map(([name]) => name))
  assert.deepEqual(endpoints.filter(([, e]) => e.useInstead && !now.has(e.useInstead)).map(([name]) => name), [])
})

import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { test } from 'node:test'

import { CONF, failure } from '../harness.mjs'

const SERVICES = join(CONF, 'services')
const CONNECT = 'daemon/connect.ts'
const OWN_PROCESS = ['bin', 'mcp']

const entries = readdirSync(SERVICES, { withFileTypes: true })
const modules = entries.filter(e => e.isDirectory()).map(e => e.name)
const code = readdirSync(CONF, { recursive: true, encoding: 'utf8' }).filter(f => f.endsWith('.ts') && !f.endsWith('.test.ts') && !f.includes('/fixtures/') && !f.startsWith('dist/'))

const importsIn = (file, text) => [...text.matchAll(/(?:from|import)\s*\(?\s*['"](\.\.?\/[^'"]+)['"]/g)].map(m => relative(CONF, resolve(CONF, dirname(file), m[1])))
const moduleOf = path => /^services\/([^/]+)\//.exec(path)?.[1] ?? null

export function wrongUse(from, to) {
  const theirs = moduleOf(to)
  if (!theirs || moduleOf(from) === theirs || OWN_PROCESS.includes(from.split('/')[0])) return false
  if (to === `services/${theirs}/public.ts`) return false
  if (to === `services/${theirs}/module.ts`) return from !== CONNECT
  return !(from.startsWith('daemon/') && /[/-]api\.ts$/.test(to))
}

export function loopIn(graph) {
  const done = new Set()
  const walk = (name, path) => {
    if (path.includes(name)) return [...path.slice(path.indexOf(name)), name]
    if (done.has(name)) return null
    done.add(name)
    for (const next of graph.get(name) ?? []) {
      const loop = walk(next, [...path, name])
      if (loop) return loop
    }
    return null
  }
  for (const name of graph.keys()) {
    const loop = walk(name, [])
    if (loop) return loop
  }
  return null
}

const uses = code.flatMap(f => importsIn(f, readFileSync(join(CONF, f), 'utf8')).map(to => [f, to]))

test('the check knows a wrong use from a right one, and finds a loop', () => {
  assert.equal(wrongUse('services/tickets/open.ts', 'services/monitors/model.ts'), true)
  assert.equal(wrongUse('services/tickets/open.ts', 'services/monitors/module.ts'), true)
  assert.equal(wrongUse('daemon/dominusd.ts', 'services/monitors/rows.ts'), true)
  assert.equal(wrongUse('daemon/dominusd.ts', 'services/monitors/module.ts'), true)
  assert.equal(wrongUse('services/tickets/open.ts', 'services/monitors/public.ts'), false)
  assert.equal(wrongUse('services/tickets/open.ts', 'services/tickets/board.ts'), false)
  assert.equal(wrongUse('services/tickets/open.ts', 'core/json.ts'), false)
  assert.equal(wrongUse(CONNECT, 'services/monitors/module.ts'), false)
  assert.equal(wrongUse('daemon/apis.ts', 'services/workspace/todos/api.ts'), false)
  assert.equal(wrongUse('daemon/apis.ts', 'services/tickets/drafts-api.ts'), false)
  assert.equal(wrongUse('services/tickets/open.ts', 'services/logs/api.ts'), true)
  assert.equal(wrongUse('mcp/tools.ts', 'services/workspace/notes.ts'), false)
  assert.deepEqual(loopIn(new Map([['a', ['b']], ['b', ['c']], ['c', ['b']]])), ['b', 'c', 'b'])
  assert.equal(loopIn(new Map([['a', ['b', 'c']], ['b', ['c']], ['c', []]])), null)
})

test('every feature is a module of its own, which the connecting file opens', () => {
  assert.ok(modules.length >= 8 && uses.length > 1000, `found only ${modules.length} modules and ${uses.length} imports`)
  const loose = entries.filter(e => !e.isDirectory() && !e.name.endsWith('.test.ts')).map(e => `services/${e.name}`)
  assert.deepEqual(loose, [], failure('Put each file in the module it belongs to, a folder in backend/services. What several modules share goes in a lower layer: core, clients, agents or server.', loose))
  const closed = modules.filter(m => !existsSync(join(SERVICES, m, 'module.ts')) || !uses.some(([from, to]) => from === CONNECT && to === `services/${m}/module.ts`))
  assert.deepEqual(closed, [], failure(`Give each module a module.ts, and open it in backend/${CONNECT}.`, closed))
})

test('a module uses another only through its public file', () => {
  const bad = uses.filter(([from, to]) => wrongUse(from, to)).map(([from, to]) => `${from} imports ${to}`)
  assert.deepEqual(
    bad,
    [],
    failure(`Import from the other module’s public.ts, and add the name there if others may use it. For something it holds while it runs, take it as an argument and pass it in backend/${CONNECT}, the only file that imports a module.ts.`, bad),
  )
})

test('modules never import each other in a loop', () => {
  const graph = new Map(modules.map(m => [m, [...new Set(uses.filter(([from]) => moduleOf(from) === m).map(([, to]) => moduleOf(to)))].filter(to => to && to !== m)]))
  const loop = loopIn(graph)
  assert.equal(loop, null, `These modules import each other: ${loop?.join(' → ')}. Pass what one of them needs in backend/${CONNECT}, tell it with an event from backend/server/module.ts, or move the shared code to a lower layer.`)
})

import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { test } from 'node:test'

import { CONF, REPO, failure } from '../harness.mjs'

const LAYER = { core: 1, settings: 2, clients: 3, agents: 4, server: 5, services: 6, bin: 7, daemon: 7, mcp: 7, release: 7 }

const ORDER = 'core < settings < clients < agents < server < services < bin, daemon, mcp, release'
const FIX = `Imports may only point down the layers: ${ORDER}. Move the shared code down to the lowest layer that uses it, or pass it in from above.`

const modules = readdirSync(CONF, { recursive: true, encoding: 'utf8' }).filter(f => f.endsWith('.ts') && !f.endsWith('.test.ts'))

function imports(file) {
  const text = readFileSync(join(CONF, file), 'utf8')
  return [...text.matchAll(/(?:from|import)\s*\(?\s*['"](\.\.?\/[^'"]+)['"]/g)].map(m => relative(CONF, resolve(CONF, dirname(file), m[1])))
}

test('the modules are found', () => {
  assert.ok(modules.length > 50, `found only ${modules.length}`)
})

test('every module is in a known layer', () => {
  const unknown = modules.filter(f => !(f.split('/')[0] in LAYER))
  assert.deepEqual(unknown, [], failure(`Put each file in one of backend's layers: ${ORDER}. A new top folder needs its place in LAYER here.`, unknown))
})

test('imports point down the layers', () => {
  const bad = []
  for (const file of modules) {
    const top = file.split('/')[0]
    for (const target of imports(file)) {
      const to = target.split('/')[0]
      if (target.startsWith('../theme/')) continue
      if (!(to in LAYER)) bad.push(`${file} imports ${target}, outside every layer`)
      else if (LAYER[to] > LAYER[top]) bad.push(`${file} (${top}) imports ${target} (${to}), a layer up`)
    }
  }
  assert.deepEqual(bad, [], failure(FIX, bad))
})

test('every background agent starts through agents/start.ts, where an untrusted repo is held for the user', () => {
  const users = modules.filter(f => /\bstartBg\b/.test(readFileSync(join(CONF, f), 'utf8')))
  assert.deepEqual(users.sort(), ['agents/launch.ts', 'agents/start.ts'], failure('Start agents with the start of agentClients in backend/agents/clients.ts. startBg on its own skips the trust check. These files use it:', users))
})

test('what starts and reaches an agent is put together in one file, so no module gets a start that lacks a check', () => {
  const makers = modules.filter(f => /\b(?:createHost|starter)\(/.test(readFileSync(join(CONF, f), 'utf8')))
  assert.deepEqual(makers.sort(), ['agents/clients.ts', 'agents/coders/host.ts', 'agents/tick.ts'], failure('Take start, host, tabs and hidden from agentClients in backend/agents/clients.ts, instead of making your own. These files make them:', makers))
})

test('the MCP server imports no dominusd code', () => {
  const bad = []
  for (const file of modules.filter(f => f.startsWith('mcp/'))) {
    for (const target of imports(file)) {
      if (target.split('/')[0] === 'daemon') bad.push(`${file} imports ${target}`)
    }
  }
  assert.deepEqual(bad, [], failure('The MCP server is its own process. Call dominusd over its API (backend/mcp/tool-kit.ts), or move the shared code to core, settings, agents or services.', bad))
})

test('the clone finder runs nothing in a clone it finds: neither it nor what it imports can start a process', () => {
  const seen = new Set()
  const walk = file => {
    if (seen.has(file)) return
    seen.add(file)
    for (const target of imports(file)) walk(target)
  }
  walk('clients/forge/checkout.ts')
  const runs = [...seen].filter(f => f === 'core/proc.ts' || /['"](node:)?child_process['"]/.test(readFileSync(join(CONF, f), 'utf8')))
  assert.deepEqual(
    runs,
    [],
    'The clone finder may run nothing in a clone it finds. Read .git and config files directly, because git there would run that clone’s fsmonitor and other config.',
  )
})

test('nothing a hook or a command runs loads Zod, because each one starts Node again and would pay for it every time', () => {
  const seen = new Map()
  const walk = (file, from) => {
    if (seen.has(file)) return
    seen.set(file, from)
    for (const target of imports(file)) walk(target, file)
  }
  for (const f of modules.filter(f => f.startsWith('bin/') || f === 'release/cli.ts')) walk(f, '')
  for (const f of readdirSync(join(CONF, 'bin'), { withFileTypes: true }).filter(e => e.isFile()))
    for (const m of readFileSync(join(CONF, 'bin', f.name), 'utf8').matchAll(/\$DOMINUS_BACKEND\/(services\/[^"]+\.ts)/g)) walk(m[1], `bin/${f.name}`)
  for (const f of readdirSync(join(REPO, 'plugins/dominus'), { recursive: true, encoding: 'utf8' }).filter(f => f.endsWith('.ts') && !f.endsWith('.test.ts')))
    for (const m of readFileSync(join(REPO, 'plugins/dominus', f), 'utf8').matchAll(/from '(?:\.\.\/)+backend\/([^']+)'/g)) walk(m[1], f)
  const bad = [...seen].filter(([f]) => /['"]zod(?:\/[^'"]*)?['"]/.test(readFileSync(join(CONF, f), 'utf8'))).map(([f, from]) => `${f}, imported by ${from}`)
  assert.deepEqual(bad, [], failure('Keep endpoint schemas (server/endpoint.ts and each api.ts) out of backend/bin and the hooks. Move what they need to a file without Zod.', bad))
})

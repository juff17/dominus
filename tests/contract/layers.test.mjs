import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { test } from 'node:test'

import { CONF } from '../harness.mjs'

const LAYER = { core: 1, settings: 2, agents: 3, services: 4, bin: 5, daemon: 5, mcp: 5, release: 5 }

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
  assert.deepEqual(unknown, [])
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
  assert.deepEqual(bad, [])
})

test('every background agent starts through services/launch.ts, where an untrusted repo is held for the user', () => {
  const users = modules.filter(f => /\bstartBg\b/.test(readFileSync(join(CONF, f), 'utf8')))
  assert.deepEqual(users.sort(), ['agents/launch.ts', 'services/launch.ts'])
})

test('the MCP server imports no dominusd code', () => {
  const bad = []
  for (const file of modules.filter(f => f.startsWith('mcp/'))) {
    for (const target of imports(file)) {
      if (target.split('/')[0] === 'daemon') bad.push(`${file} imports ${target}`)
    }
  }
  assert.deepEqual(bad, [])
})

test('the clone finder runs nothing in a clone it finds: neither it nor what it imports can start a process', () => {
  const seen = new Set()
  const walk = file => {
    if (seen.has(file)) return
    seen.add(file)
    for (const target of imports(file)) walk(target)
  }
  walk('services/monitors/checkout.ts')
  const runs = [...seen].filter(f => f === 'core/proc.ts' || /['"](node:)?child_process['"]/.test(readFileSync(join(CONF, f), 'utf8')))
  assert.deepEqual(
    runs,
    [],
    'The clone finder may run nothing in a clone it finds. Read .git and config files directly, because git there would run that clone’s fsmonitor and other config.',
  )
})

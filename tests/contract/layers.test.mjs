// The layers of docs/architecture.md: a module imports only from its own
// layer or the ones below, and apps never import each other: what two
// share is in services/. Tests may import anything.
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { test } from 'node:test'

import { CONF } from '../harness.mjs'

// bin/lib holds the typed parts of the entry scripts, above every layer.
// mcp/ is the MCP server, a client of dominusd beside it.
// services/ is the code every client shares (the hub, the tray, the
// viewers, dominusd); it never draws, so it takes nothing from tui/.
const LAYER = { core: 1, settings: 2, tui: 3, agents: 4, services: 5, hub: 6, tray: 6, viewer: 6, bin: 7, daemon: 7, mcp: 7 }

const modules = readdirSync(CONF, { recursive: true, encoding: 'utf8' }).filter(f => f.endsWith('.ts') && !f.endsWith('.test.ts'))

function imports(file) {
  const text = readFileSync(join(CONF, file), 'utf8')
  return [...text.matchAll(/(?:from|import)\s*\(?\s*['"](\.\.?\/[^'"]+)['"]/g)].map(m => relative(CONF, resolve(CONF, dirname(file), m[1])))
}

// A rename of every module (as from .mjs to .ts) would otherwise leave the
// tests below checking nothing and passing.
test('the modules are found', () => {
  assert.ok(modules.length > 50, `found only ${modules.length}`)
})

test('every module is in a known layer', () => {
  const unknown = modules.filter(f => !(f.split('/')[0] in LAYER))
  assert.deepEqual(unknown, [])
})

test('imports point down the layers, never between apps, and never from services to the terminal kit', () => {
  const bad = []
  for (const file of modules) {
    const top = file.split('/')[0]
    for (const target of imports(file)) {
      const to = target.split('/')[0]
      if (!(to in LAYER)) bad.push(`${file} imports ${target}, outside every layer`)
      else if (LAYER[to] > LAYER[top]) bad.push(`${file} (${top}) imports ${target} (${to}), a layer up`)
      else if (LAYER[top] === 6 && LAYER[to] === 6 && to !== top) bad.push(`${file} (${top}) imports ${target}, another app`)
      else if (top === 'services' && to === 'tui') bad.push(`${file} imports ${target}: services draw nothing`)
    }
  }
  assert.deepEqual(bad, [])
})

// dominusd runs only services/ and below, never an app's screen code: the
// apps are its clients.
test('dominusd imports no app code', () => {
  const bad = []
  for (const file of modules.filter(f => f.startsWith('daemon/'))) {
    for (const target of imports(file)) {
      if (['hub', 'tray', 'viewer', 'tui'].includes(target.split('/')[0])) bad.push(`${file} imports ${target}`)
    }
  }
  assert.deepEqual(bad, [])
})

// The MCP server reaches dominusd only through its API, with its own token:
// importing dominusd's code would be a way round the caller check.
test('the MCP server imports no dominusd or app code', () => {
  const bad = []
  for (const file of modules.filter(f => f.startsWith('mcp/'))) {
    for (const target of imports(file)) {
      if (['daemon', 'hub', 'tray', 'viewer', 'tui'].includes(target.split('/')[0])) bad.push(`${file} imports ${target}`)
    }
  }
  assert.deepEqual(bad, [])
})

// The layers of docs/architecture.md: a backend module imports only from its
// own layer or the ones below. Tests may import anything.
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { test } from 'node:test'

import { CONF } from '../harness.mjs'

// bin/lib holds the typed parts of the entry scripts, above every layer.
// dominusd (daemon/) and the MCP server (mcp/) sit there too: services/ is
// the code they share.
const LAYER = { core: 1, settings: 2, agents: 3, services: 4, bin: 5, daemon: 5, mcp: 5 }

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

test('imports point down the layers', () => {
  const bad = []
  for (const file of modules) {
    const top = file.split('/')[0]
    for (const target of imports(file)) {
      const to = target.split('/')[0]
      // The theme (theme/verdigris.json) is data every part reads.
      if (target.startsWith('../theme/')) continue
      if (!(to in LAYER)) bad.push(`${file} imports ${target}, outside every layer`)
      else if (LAYER[to] > LAYER[top]) bad.push(`${file} (${top}) imports ${target} (${to}), a layer up`)
    }
  }
  assert.deepEqual(bad, [])
})

// The MCP server reaches dominusd only through its API, with its own token:
// importing dominusd's code would be a way round the caller check.
test('the MCP server imports no dominusd code', () => {
  const bad = []
  for (const file of modules.filter(f => f.startsWith('mcp/'))) {
    for (const target of imports(file)) {
      if (target.split('/')[0] === 'daemon') bad.push(`${file} imports ${target}`)
    }
  }
  assert.deepEqual(bad, [])
})

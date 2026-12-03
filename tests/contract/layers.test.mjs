// The layers of docs/architecture.md: a module imports only from its own
// layer or the ones below, and apps import each other only through the
// tray's libraries. Tests may import anything.
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { test } from 'node:test'

import { CONF } from '../harness.mjs'

// bin/lib holds the typed parts of the entry scripts, above every layer.
// services/ is the code every client shares (the hub, the tray, the
// viewers, dominusd); it never draws, so it takes nothing from tui/.
const LAYER = { core: 1, settings: 2, tui: 3, agents: 4, services: 5, hub: 6, tray: 6, viewer: 6, bin: 7, daemon: 7 }
// What an app may take from another app.
const SHARED = new Set(['tray/approvals.ts', 'tray/links.ts', 'tray/navigate.ts'])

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

test('imports point down the layers, and between apps only to the shared tray libraries', () => {
  const bad = []
  for (const file of modules) {
    const top = file.split('/')[0]
    for (const target of imports(file)) {
      const to = target.split('/')[0]
      if (!(to in LAYER)) bad.push(`${file} imports ${target}, outside every layer`)
      else if (LAYER[to] > LAYER[top]) bad.push(`${file} (${top}) imports ${target} (${to}), a layer up`)
      else if (LAYER[top] === 6 && LAYER[to] === 6 && to !== top && !SHARED.has(target)) bad.push(`${file} (${top}) imports ${target}, another app`)
    }
  }
  assert.deepEqual(bad, [])
})

// dominusd should run only services/ and below, never an app's screen code.
// These are the imports that still do; the list may only shrink, as stage
// 3b moves each into services/. One gone from the code must leave the list
// too, so the list never hides a new one.
const DAEMON_STILL_USES = new Set([
  'daemon/agents.ts imports tray/navigate.ts',
  'daemon/context.ts imports tray/approvals.ts',
  'daemon/context.ts imports tray/items.ts',
  'daemon/context.ts imports tray/tray.ts',
  'daemon/context.ts imports viewer/approvals/state.ts',
  'daemon/media.ts imports viewer/diagrams/diagram.ts',
  'daemon/monitors.ts imports viewer/monitors/effects.ts',
  'daemon/monitors.ts imports viewer/monitors/logs/sources.ts',
  'daemon/monitors.ts imports viewer/monitors/logs/state.ts',
  'daemon/monitors.ts imports viewer/monitors/options.ts',
  'daemon/monitors.ts imports viewer/monitors/pipes/pipelines.ts',
  'daemon/monitors.ts imports viewer/monitors/prs/attach.ts',
  'daemon/monitors.ts imports viewer/monitors/rows.ts',
  'daemon/monitors.ts imports viewer/monitors/state.ts',
  'daemon/proposals.ts imports tray/navigate.ts',
  'daemon/proposals.ts imports viewer/approvals/effects.ts',
  'daemon/proposals.ts imports viewer/approvals/state.ts',
  'daemon/proposals.ts imports viewer/diff/diff.ts',
  'daemon/settings.ts imports viewer/help/help.ts',
  'daemon/tickets.ts imports viewer/tickets/effects.ts',
  'daemon/tickets.ts imports viewer/tickets/state.ts',
  'daemon/todos.ts imports viewer/todo/effects.ts',
  'daemon/todos.ts imports viewer/todo/state.ts',
  'daemon/todos.ts imports viewer/todo/todo.ts',
  'daemon/tray.ts imports tray/items.ts',
  'daemon/tray.ts imports tray/tray.ts',
])

test('dominusd imports no app code beyond what it still uses, and that list only shrinks', () => {
  const now = new Set()
  for (const file of modules.filter(f => f.startsWith('daemon/'))) {
    for (const target of imports(file)) {
      const to = target.split('/')[0]
      if (['hub', 'tray', 'viewer', 'tui'].includes(to)) now.add(`${file} imports ${target}`)
    }
  }
  assert.deepEqual([...now].filter(x => !DAEMON_STILL_USES.has(x)), [], 'new imports of app code into dominusd')
  assert.deepEqual([...DAEMON_STILL_USES].filter(x => !now.has(x)), [], 'gone from the code: take them off DAEMON_STILL_USES')
})

import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { parse } from 'yaml'

import { FEATURES, VIEWS } from '../../desktop/tests/features.mjs'
import { CONF, REPO } from '../harness.mjs'

const { PAGES } = await import(join(CONF, 'settings', 'pages.ts'))
const MAP = 'desktop/tests/features.mjs'

test('every screen in the sidebar is in the feature map', () => {
  const known = new Set(FEATURES.map(f => f.id))
  const missing = [...PAGES.map(p => p.id), 'settings'].filter(id => !known.has(id))
  assert.deepEqual(missing, [], `Add each screen to ${MAP}: what it does, its code, routes, tests and how to open it. Missing: ${missing.join(', ')}`)
})

test('each feature says what it does and can be opened, under names of their own', () => {
  for (const f of FEATURES) {
    assert.ok(f.does.length > 40, `${f.id}: say what it does for the user, in ${MAP}`)
    assert.ok(Object.keys(f.views).length > 0, `${f.id}: add a view to ${MAP}, so npm run look can open it`)
  }
  assert.equal(VIEWS.size, FEATURES.reduce((n, f) => n + Object.keys(f.views).length, 0), 'two views share a name')
})

test('the code, tests and routes it names exist', () => {
  const paths = parse(readFileSync(join(REPO, 'docs/api/openapi.yaml'), 'utf8')).paths
  const gone = FEATURES.flatMap(f => [...f.code, ...f.tests].filter(p => !existsSync(join(REPO, p))).map(p => `${f.id}: ${p}`))
  assert.deepEqual(gone, [], `These files moved or went: name the ones that cover it now in ${MAP}.\n${gone.join('\n')}`)
  const unknown = FEATURES.flatMap(f => f.routes.filter(r => !paths[r]).map(r => `${f.id}: ${r}`))
  assert.deepEqual(unknown, [], `These routes aren't in docs/api/openapi.yaml: fix them in ${MAP}.\n${unknown.join('\n')}`)
})

test('each main task of a feature names the desktop test that does it from start to finish', () => {
  const titles = file => new Set([...readFileSync(join(REPO, file), 'utf8').matchAll(/^test\('((?:[^'\\]|\\.)*)', async/gm)].map(m => m[1]))
  const bare = FEATURES.filter(f => !f.tasks.length).map(f => f.id)
  assert.deepEqual(bare, [], `Add what the user does there to tasks in ${MAP}, with a test that does it.`)
  const gone = FEATURES.flatMap(f => f.tasks.filter(t => !f.tests.includes(t.file) || !titles(t.file).has(t.test)).map(t => `${f.id}: ${t.does}`))
  assert.deepEqual(gone, [], `These tasks name a test that isn't there, or a file missing from the feature's tests. Fix them in ${MAP}.\n${gone.join('\n')}`)
})

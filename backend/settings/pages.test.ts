import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { row } from './catalog.ts'
import { HOME, pageOf } from './pages.ts'
import { load, set } from './settings.ts'

const fresh = () => join(mkdtempSync(join(tmpdir(), 'pages-')), 'settings.json')

test('Home page offers every sidebar page, in its order and under its name', () => {
  assert.deepEqual(row('general.homePage').choices?.map(c => `${c.value} ${c.label}`), ['hub Hub', 'board Board', 'session Sessions', 'logs Logs', 'monitors Monitors', 'approvals Approvals', 'tickets Tickets', 'todo Todo', 'diagrams Diagrams', 'automations Automations'])
  assert.equal(row('general.homePage').look, 'menu')
})

test('the app opens on Board until another page is saved', () => {
  const file = fresh()
  assert.equal(load(file)['general.homePage'], 'board')
  set('general.homePage', 'tickets', file)
  assert.equal(load(file)['general.homePage'], 'tickets')
})

test('a page that is gone, or isn’t in the sidebar’s list, opens Board', () => {
  const file = fresh()
  writeFileSync(file, JSON.stringify({ 'general.homePage': 'settings' }))
  assert.equal(load(file)['general.homePage'], HOME)
  assert.equal(pageOf('todo'), 'todo')
  for (const id of ['settings', 'gone', '', undefined]) assert.equal(pageOf(id), HOME)
})

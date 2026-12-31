import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { test } from 'node:test'

import { CONF, REPO, failure } from '../harness.mjs'

const DRIVER = 'core/database.ts'
const code = readdirSync(CONF, { recursive: true, encoding: 'utf8' }).filter(f => f.endsWith('.ts') && !f.endsWith('.test.ts'))
const textOf = file => readFileSync(join(CONF, file), 'utf8')
const importsOf = file => [...textOf(file).matchAll(/^(?:import|export)\s(?!type )[^'"()]*?from\s*['"](\.\.?\/[^'"]+\.ts)['"]/gm)].map(m => relative(CONF, resolve(CONF, dirname(file), m[1])))

test('one file talks to SQLite, so another driver can take its place', () => {
  const others = code.filter(f => f !== DRIVER && /['"]node:sqlite['"]/.test(textOf(f)))
  assert.deepEqual(others, [], failure(`Go through backend/${DRIVER}.`, others))
})

test('no hook, command or watcher loads the database: only dominusd writes it, and each of them starts Node again and would pay for it', () => {
  const from = new Map()
  const walk = (file, by) => {
    if (from.has(file)) return
    from.set(file, by)
    for (const target of importsOf(file)) walk(target, file)
  }
  for (const f of code.filter(f => f.startsWith('bin/') || f.startsWith('mcp/') || f === 'release/cli.ts')) walk(f, '')
  for (const f of readdirSync(join(CONF, 'bin'), { withFileTypes: true }).filter(e => e.isFile() && e.name !== 'dominusd'))
    for (const m of readFileSync(join(CONF, 'bin', f.name), 'utf8').matchAll(/\$DOMINUS_BACKEND\/([^"]+\.ts)/g)) walk(m[1], `bin/${f.name}`)
  for (const f of readdirSync(join(REPO, 'plugins/dominus'), { recursive: true, encoding: 'utf8' }).filter(f => f.endsWith('.ts') && !f.endsWith('.test.ts')))
    for (const m of readFileSync(join(REPO, 'plugins/dominus', f), 'utf8').matchAll(/from '(?:\.\.\/)+backend\/([^']+)'/g)) walk(m[1], f)
  assert.ok(from.has('services/monitors/watchers/pr.ts') && from.has('bin/lib/todo-cli.ts'), 'the walk missed the watchers or the todo command')
  const path = []
  for (let at = from.has(DRIVER) ? DRIVER : ''; at; at = from.get(at)) path.push(at)
  assert.deepEqual(path, [], failure('Ask dominusd over its API, or load the file with import() when the command needs it.', path))
})

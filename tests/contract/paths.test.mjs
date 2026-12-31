import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'

import { BIN, CONF, REPO, sandbox } from '../harness.mjs'

const read = f => readFileSync(f, 'utf8')
const files = dir => readdirSync(dir, { withFileTypes: true }).filter(d => d.isFile()).map(d => d.name).sort()
const executable = f => (statSync(f).mode & 0o111) === 0o111
const exists = f => {
  try {
    statSync(f)
    return true
  } catch {
    return false
  }
}
const tree = dir => readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter(f => statSync(join(dir, f)).isFile())

function references() {
  const refs = []
  const add = (where, rel) => refs.push([where, rel])
  for (const s of [...files(BIN), ...files(join(BIN, 'lib')).map(f => `lib/${f}`)]) {
    const text = read(join(BIN, s))
    for (const m of text.matchAll(/source "\$\(dirname "\$\(readlink -f "\$0"\)"\)\/([\w./-]+)"/g)) add(`backend/bin/${s}`, `backend/bin/${m[1]}`)
    for (const m of text.matchAll(/\$DOMINUS_BACKEND\/((?:bin|core|daemon|mcp|services|settings|agents)(?:\/[\w.-]+)+)/g)) add(`backend/bin/${s}`, `backend/${m[1]}`)
  }
  for (const f of tree(CONF).filter(f => f.endsWith('.ts') && !f.endsWith('.test.ts'))) {
    const text = read(join(CONF, f))
    for (const m of text.matchAll(/\bbin\('([\w.-]+)'\)/g)) add(`backend/${f}`, `backend/bin/${m[1]}`)
  }
  const desktop = join(REPO, 'desktop', 'src', 'main')
  for (const f of files(desktop)) for (const m of read(join(desktop, f)).matchAll(/'backend', 'bin', '([\w.-]+)'/g)) add(`desktop/src/main/${f}`, `backend/bin/${m[1]}`)
  const linked = [
    ['dominus plugin hooks.json', join(REPO, 'plugins', 'dominus', 'hooks', 'hooks.json')],
    ['dominus plugin plugin.json', join(REPO, 'plugins', 'dominus', '.claude-plugin', 'plugin.json')],
    ['antigravity plugin hooks.json', join(REPO, 'plugins', 'antigravity', 'hooks.json')],
    ['backend core/prompts/todo-handoff.ts', join(CONF, 'core', 'prompts', 'todo-handoff.ts')],
    ['backend services/workspace/todos/store.ts', join(CONF, 'services', 'workspace', 'todos', 'store.ts')],
    ...tree(join(REPO, 'plugins', 'dominus', 'skills'))
      .filter(f => f.endsWith('.md'))
      .map(f => [`dominus plugin skills/${f}`, join(REPO, 'plugins', 'dominus', 'skills', f)]),
  ]
  for (const [where, f] of linked) for (const m of read(f).matchAll(/\.local\/share\/dominus\/(?:current\/)?([\w./-]+[\w-])/g)) add(where, m[1])
  return refs
}

const REFS = references()

test('the scan finds references in every kind of file that names one', () => {
  const from = where => REFS.filter(([w]) => w === where || w.startsWith(where)).map(r => r[1])
  const kinds = {
    'backend/bin/dominusd': /^backend\/daemon\/dominusd\.ts$/,
    'backend/bin/dominus-lib.sh': /^backend\/bin\/lib\/core\.sh$/,
    'backend/services/agents/': /^backend\/bin\/dominus-term$/,
    'dominus plugin hooks.json': /^backend\/bin\/dominus-hook$/,
    'dominus plugin plugin.json': /^backend\/bin\/dominus-mcp-headers$/,
    'antigravity plugin hooks.json': /^backend\/bin\/dominus-session-hook$/,
    'dominus plugin skills/': /^backend\/bin\/dominus-watch-pr$/,
  }
  for (const [where, kind] of Object.entries(kinds)) {
    const found = from(where)
    assert.ok(found.some(rel => kind.test(rel)), `nothing found in ${where} like ${kind}: ${found.join(', ') || 'none'}`)
  }
})

test('every referenced file exists, and every referenced program is executable', () => {
  for (const [where, rel] of REFS) {
    const file = join(REPO, rel)
    assert.ok(exists(file), `${where} names ${rel}, which isn't there`)
    if (/(^|\/)bin\/[^/]+$|dominus-tray$/.test(rel) && !rel.endsWith('.sh')) assert.ok(executable(file), `${rel} (named in ${where}) isn't executable`)
  }
})

test('every program in a bin/ is executable and named somewhere; the libraries are only sourced', () => {
  const namedByOlderPlugins = 'backend/bin/dominus-mcp'
  const named = new Set([...REFS.map(r => r[1]), namedByOlderPlugins])
  for (const s of files(BIN)) {
    assert.ok(named.has(`backend/bin/${s}`), `nothing names backend/bin/${s}`)
    if (s.endsWith('.sh')) assert.equal(executable(join(BIN, s)), false, `backend/bin/${s}`)
    else assert.ok(executable(join(BIN, s)), `backend/bin/${s}`)
  }
})

test('the desktop bundle sits where api.ts looks up from it for dominusd', () => {
  const why = 'desktop/src/main/api.ts finds dominusd two folders above the bundle when DOMINUS_REPO is unset. Keep the bundle in desktop/dist, or move that path with it.'
  const build = read(join(REPO, 'desktop', 'build.mjs'))
  const out = build.match(/^const OUT = join\(HERE, '([\w./-]+)'\)$/m)?.[1]
  assert.equal(out, 'dist', why)
  assert.match(build, /entryPoints: \[join\(HERE, 'src\/main\/main\.ts'\)\], outfile: join\(OUT, 'main\.js'\)/, why)
  const api = read(join(REPO, 'desktop', 'src', 'main', 'api.ts'))
  const ups = api.match(/process\.env\.DOMINUS_REPO \?\? join\(import\.meta\.dirname((?:, '\.\.')+)\), 'backend', 'bin', 'dominusd'\)/)?.[1]
  assert.ok(ups, why)
  const levels = ups.split(',').filter(s => s.trim()).map(() => '..')
  assert.ok(exists(join(REPO, 'desktop', out, ...levels, 'backend', 'bin', 'dominusd')), why)
})

test('lib/core.sh’s claude_bin looks where claudeBin in core/paths.ts does', () => {
  const box = sandbox('contract-paths')
  try {
    const fake = path => {
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, '#!/bin/sh\n', { mode: 0o755 })
      return path
    }
    const home = box.env.HOME
    const onPath = fake(join(home, 'bin', 'claude'))
    const saved = fake(join(home, 'saved', 'claude'))
    const env = { ...box.env, PATH: '/usr/bin:/bin' }
    const lib = join(BIN, 'dominus-lib.sh')
    const shell = extra => spawnSync('/bin/bash', ['-c', 'source "$1"; claude_bin', 'bash', lib], { env: { ...env, ...extra }, encoding: 'utf8' }).stdout
    const node = extra => spawnSync(process.execPath, [join(CONF, 'core/paths.ts'), 'claude'], { env: { ...env, ...extra }, encoding: 'utf8' }).stdout
    const both = (extra, want) => {
      assert.equal(shell(extra), `${want}\n`)
      assert.equal(node(extra), `${want}\n`)
    }
    both({ PATH: `${dirname(onPath)}:/usr/bin:/bin` }, onPath)
    both({ AGENT_HUB_CLAUDE: '/opt/claude' }, '/opt/claude')
    const file = spawnSync('/bin/bash', ['-c', 'source "$1"; echo "$AH_CLAUDE"', 'bash', lib], { env, encoding: 'utf8' }).stdout.trim()
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, `${saved}\n`)
    both({}, saved)
    rmSync(file)
    both({}, fake(join(home, '.local/bin/claude')))
  } finally {
    box.cleanup()
  }
})

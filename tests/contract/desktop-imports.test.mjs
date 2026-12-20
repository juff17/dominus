import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { test } from 'node:test'

import { REPO } from '../harness.mjs'

const SRC = join(REPO, 'desktop', 'src')
const files = readdirSync(SRC, { recursive: true, encoding: 'utf8' }).filter(f => /\.tsx?$/.test(f) && !/\.test\./.test(f))
const MAIN_MAY = ['core', 'settings', 'release']
const NEVER = ['daemon', 'mcp', 'bin']

const valuesOf = list => list.split(',').some(name => name.trim() && !name.trim().startsWith('type '))

function importsOf(path) {
  const text = readFileSync(path, 'utf8')
  return [...text.matchAll(/(?:^|\n)\s*(?:import|export)\s+(type\s+)?(\{[^}]*\}|[\w*\s,]+)?\s*(?:from\s+)?['"]([^'"]+)['"]/g)].map(m => ({
    to: m[3],
    isType: !!m[1] || (!!m[2]?.startsWith('{') && !valuesOf(m[2].slice(1, -1))),
  }))
}

const backendOf = (path, to) => (to.startsWith('.') ? relative(REPO, resolve(dirname(path), to)) : '')
const isPage = f => f.startsWith('renderer/') || f === 'preload.ts'

test('the app is found', () => {
  assert.ok(files.length > 50, `found only ${files.length}`)
})

test('the desktop app uses no module of dominusd, the MCP server or the commands', () => {
  const bad = files.flatMap(f =>
    importsOf(join(SRC, f))
      .map(i => backendOf(join(SRC, f), i.to))
      .filter(to => to.startsWith('backend/') && (NEVER.includes(to.split('/')[1]) || (!isPage(f) && !MAIN_MAY.includes(to.split('/')[1]))))
      .map(to => `desktop/src/${f} imports ${to}`),
  )
  assert.deepEqual(bad, [], `The app talks to dominusd over its API (desktop/src/main/api.ts). Electron's side may share ${MAIN_MAY.join(', ')}, and pages may also share types and small pure modules of agents and services. Move what both need down there.\n${bad.join('\n')}`)
})

test('a page only runs backend modules that need no Node', () => {
  const bad = []
  for (const f of files.filter(isPage)) {
    const seen = new Set()
    const walk = (path, trail) => {
      for (const { to, isType } of importsOf(path)) {
        if (isType) continue
        if (to.startsWith('node:')) bad.push(`${trail.join(' → ')} needs ${to}`)
        const next = to.startsWith('.') ? resolve(dirname(path), to) : ''
        if (!next.startsWith(join(REPO, 'backend')) || seen.has(next) || !next.endsWith('.ts') || !existsSync(next)) continue
        seen.add(next)
        walk(next, [...trail, relative(REPO, next)])
      }
    }
    for (const { to, isType } of importsOf(join(SRC, f))) {
      const next = to.startsWith('.') ? resolve(dirname(join(SRC, f)), to) : ''
      if (isType || !next.startsWith(join(REPO, 'backend')) || !next.endsWith('.ts')) continue
      walk(next, [`desktop/src/${f}`, relative(REPO, next)])
    }
  }
  assert.deepEqual(bad, [], `A page runs in the browser, where node: modules don't exist. Split the pure part into its own file and import that, as backend/services/monitors/tally.ts does.\n${bad.join('\n')}`)
})

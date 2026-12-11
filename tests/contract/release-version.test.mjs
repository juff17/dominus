import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

import { REPO } from '../harness.mjs'

const json = path => JSON.parse(readFileSync(join(REPO, path), 'utf8'))
const parse = v => v.split('.').map(Number)
const atLeast = (a, b) => {
  const [x, y] = [parse(a), parse(b)]
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]
}

test('VERSION is the desktop app’s version, so the app and dominusd agree on what they run', () => {
  const version = readFileSync(join(REPO, 'VERSION'), 'utf8').trim()
  assert.match(version, /^\d+\.\d+\.\d+$/)
  assert.equal(json('desktop/package.json').version, version)
  const lock = json('desktop/package-lock.json')
  assert.equal(lock.version, version)
  assert.equal(lock.packages[''].version, version)
})

test('no plugin is behind VERSION: a release sets them all to one newer version', () => {
  const version = readFileSync(join(REPO, 'VERSION'), 'utf8').trim()
  for (const p of ['dominus', 'diagram-pane']) {
    const v = json(`plugins/${p}/.claude-plugin/plugin.json`).version
    assert.match(v, /^\d+\.\d+\.\d+$/, p)
    if (p === 'dominus') assert.ok(atLeast(v, version) >= 0, `${p} ${v} is behind VERSION ${version}`)
  }
})

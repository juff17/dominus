import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { parse } from 'yaml'

import { REPO, failure } from '../harness.mjs'

const read = path => readFileSync(join(REPO, path), 'utf8')
const dependabot = parse(read('.github/dependabot.yml'))
const npm = dependabot.updates.find(u => u['package-ecosystem'] === 'npm')
const { jobs } = parse(read('.github/workflows/tests.yml'))

const atLeast = (version, floor) => {
  const [a, b] = [version, floor].map(v => v.split('.').map(Number))
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i]
  return true
}

test('every npm root Dependabot watches gates new installs as long as its cooldown', () => {
  const days = npm.cooldown['default-days']
  const wrong = npm.directories
    .map(dir => join(dir.replace(/^\//, ''), '.npmrc'))
    .filter(path => !existsSync(join(REPO, path)) || read(path).match(/^min-release-age=(\d+)$/m)?.[1] !== String(days))
  assert.deepEqual(wrong, [], failure(`Give each of these an .npmrc with min-release-age=${days}, the cooldown default-days in .github/dependabot.yml, so a lockfile made by hand waits as long as Dependabot does:`, wrong))
})

test('Dependabot looks for npm updates every week', () => {
  assert.equal(npm.schedule.interval, 'weekly', 'Set the npm schedule in .github/dependabot.yml to weekly. Monthly runs leave Electron a month behind Chrome security fixes.')
})

test('.node-version names an exact Node 26 with the JSON.parse fix', () => {
  const version = read('.node-version').trim()
  assert.match(version, /^\d+\.\d+\.\d+$/, 'Write an exact version in .node-version, so fnm installs it instead of reusing an older 26.x.')
  assert.ok(atLeast(version, '26.15.1'), `.node-version is ${version}. Raise it to 26.15.1 or later, which fixes CVE-2026-143945 in JSON.parse.`)
})

test('every setup-node step asks for the newest release of its line', () => {
  const steps = Object.entries(jobs).flatMap(([job, { steps = [] }]) => steps.filter(s => s.uses?.startsWith('actions/setup-node@')).map(s => ({ job, s })))
  assert.ok(steps.length > 0)
  const stale = steps.filter(({ s }) => s.with?.['check-latest'] !== true).map(({ job }) => job)
  assert.deepEqual(stale, [], failure('Add check-latest: true to setup-node in these jobs, or the runner cache hands out an unpatched Node:', stale))
})

test('releases bundle a Node 24 with the December 2026 security fixes', () => {
  const version = read('scripts/release-build.sh').match(/^NODE_VERSION=(\d+\.\d+\.\d+)$/m)?.[1] ?? ''
  assert.ok(version !== '' && atLeast(version, '24.24.0'), `NODE_VERSION in scripts/release-build.sh is ${version || 'missing'}. Raise it to 24.24.0 or later, the 2026-12-07 security release.`)
})

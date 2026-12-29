import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, test } from 'node:test'
import { parse } from 'yaml'

import { SHARDS, everyTest, testsFor } from '../../desktop/tests/run.mjs'
import { REPO } from '../harness.mjs'

const flow = parse(readFileSync(join(REPO, '.github/workflows/tests.yml'), 'utf8'))
const { jobs } = flow
const root = mkdtempSync(join(tmpdir(), 'ci-jobs-'))
after(() => rmSync(root, { recursive: true, force: true }))

const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', APP_ROOT: root }
const git = (...args) => execFileSync('git', args, { cwd: root, env, encoding: 'utf8' }).trim()
function commit(files) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), text)
  }
  git('add', '-A')
  git('commit', '-qm', 'x')
  return git('rev-parse', 'HEAD')
}

git('init', '-q')
const base = commit({
  'desktop/src/renderer/main.ts': "import { a } from '../../../backend/core/a.ts'\n",
  'desktop/src/renderer/main.test.ts': "import { t } from '../../../backend/core/only-tests.ts'\n",
  'backend/core/a.ts': "import { b } from './b.ts'\n",
  'backend/core/b.ts': 'export const b = 1\n',
  'backend/core/other.ts': 'export const other = 1\n',
  'backend/core/only-tests.ts': 'export const t = 1\n',
})

function jobsFor(files, o = {}) {
  git('checkout', '-q', base)
  const head = commit(files)
  const output = join(root, '.git', 'output')
  writeFileSync(output, '')
  const r = spawnSync(join(REPO, 'scripts/ci-changes.sh'), [], { cwd: root, env: { ...env, GITHUB_OUTPUT: output, BASE_SHA: base, HEAD_SHA: head, EVENT: 'pull_request', ...o }, encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  return Object.fromEntries(readFileSync(output, 'utf8').trim().split('\n').map(l => l.split('=')))
}

test('the desktop tests run for the app, and for every backend file the app is built from', () => {
  assert.deepEqual(jobsFor({ 'desktop/src/renderer/main.ts': 'x' }), { desktop: 'true', windows: 'false' })
  assert.deepEqual(jobsFor({ 'backend/core/b.ts': 'x' }), { desktop: 'true', windows: 'false' })
  assert.deepEqual(jobsFor({ 'backend/core/other.ts': 'x' }), { desktop: 'false', windows: 'false' })
  assert.deepEqual(jobsFor({ 'backend/core/only-tests.ts': 'x' }), { desktop: 'false', windows: 'false' })
})

test('the window tests run on a PR only for the files they cover, and every night', () => {
  assert.deepEqual(jobsFor({ 'desktop/src/main/windows.ts': 'x' }), { desktop: 'true', windows: 'true' })
  assert.deepEqual(jobsFor({ 'scripts/ci-apt.sh': 'x' }), { desktop: 'true', windows: 'true' })
  assert.deepEqual(jobsFor({ 'backend/core/other.ts': 'y' }, { EVENT: 'schedule' }), { desktop: 'true', windows: 'true' })
  assert.deepEqual(jobsFor({ 'backend/core/other.ts': 'z' }, { BASE_SHA: '' }), { desktop: 'true', windows: 'true' })
})

const verdict = needs => spawnSync(join(REPO, 'scripts/ci-ok.sh'), [], { env: { ...process.env, NEEDS: JSON.stringify(needs) }, encoding: 'utf8' })

test('ci-ok passes on passed and skipped jobs, and names the ones that stop the merge', () => {
  assert.equal(verdict({ unit: { result: 'success' }, desktop: { result: 'skipped' } }).status, 0)
  const r = verdict({ unit: { result: 'failure' }, api: { result: 'cancelled' }, lint: { result: 'success' } })
  assert.equal(r.status, 1)
  assert.match(r.stdout, /unit: failure\napi: cancelled/)
  assert.notEqual(spawnSync(join(REPO, 'scripts/ci-ok.sh'), [], { env: { ...process.env, NEEDS: 'not json' } }).status, 0)
})

test('ci-ok waits for every other job', () => {
  const others = Object.keys(jobs).filter(j => j !== 'ci-ok')
  assert.deepEqual([...jobs['ci-ok'].needs].sort(), others.sort(), 'Add the new job to the needs of ci-ok in .github/workflows/tests.yml')
  assert.equal(jobs['ci-ok'].if, 'always()', 'Keep if: always() on ci-ok, or a failed job would skip it, and GitHub counts a skipped required check as passed.')
})

test('every desktop test runs in exactly one shard, a new one in rest', () => {
  assert.deepEqual([...jobs.desktop.strategy.matrix.shard].sort(), Object.keys(SHARDS).sort())
  const run = Object.keys(SHARDS).flatMap(s => testsFor(['--shard', s]))
  const onDisk = readdirSync(join(REPO, 'desktop', 'tests')).flatMap(f => (f.endsWith('.test.mjs') && f !== 'tray.test.mjs' ? [f.slice(0, -'.test.mjs'.length)] : []))
  assert.deepEqual(run.sort(), onDisk.sort())
  assert.deepEqual(testsFor(['--shard', 'rest'], [...everyTest(), 'brand-new']).includes('brand-new'), true)
  assert.throws(() => testsFor(['--shard', 'nope']), /Pick one of/)
  assert.throws(() => testsFor(['nope']), /No desktop test/)
})

test('each commit on main keeps its own run, so a quick merge never cancels the one before', () => {
  assert.match(flow.concurrency.group, /github\.event_name == 'push' && github\.sha/, 'Keep github.sha in the concurrency group for pushes: GitHub cancels a waiting run when another joins its group.')
})

test('the suites run beside a checkout .env on Node 26, as on a machine in use, and without one on the oldest Node', () => {
  for (const suite of ['unit', 'contract', 'api', 'hub']) {
    const at = jobs[suite].steps.findIndex(s => s.run === 'cp tests/fixtures/checkout.env .env')
    assert.ok(at >= 0 && at < jobs[suite].steps.findIndex(s => s.run === `./test.sh ${suite}`), `Copy tests/fixtures/checkout.env to .env before ./test.sh ${suite}`)
    assert.equal(jobs[suite].steps[at].if, "matrix.node == '26'")
  }
})

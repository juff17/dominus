import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

import { REPO } from '../harness.mjs'

const GH = `#!/usr/bin/env node
const fs = require('node:fs')
const { execFileSync } = require('node:child_process')
const file = process.env.GH_WORLD
const w = JSON.parse(fs.readFileSync(file, 'utf8'))
const args = process.argv.slice(2)
w.calls.push(args.join(' '))
const jq = data => {
  const at = args.indexOf('--jq')
  process.stdout.write(at < 0 ? JSON.stringify(data) : execFileSync('jq', ['-r', args[at + 1]], { input: JSON.stringify(data) }))
}
const did = args.slice(0, 2).join(' ')
if (did === 'pr list') jq(w.pr ? [w.pr] : [])
else if (did === 'pr create') {
  w.pr = { url: 'https://pr/1', state: 'OPEN', headRefOid: 'abc', mergeCommit: null, body: fs.readFileSync(args[args.indexOf('--body-file') + 1], 'utf8') }
  console.log(w.pr.url)
} else if (did === 'pr view') jq(w.pr)
else if (args[0] === 'api' && args[1] === 'repos/o/r/compare/main...release-v1.1.0') jq({ behind_by: w.behind.length > 1 ? w.behind.shift() : w.behind[0] })
else if (did === 'run list') jq(w.runs.length > 1 ? w.runs.shift() : w.runs[0])
else if (did === 'pr update-branch') w.pr.headRefOid = 'def'
else if (did === 'pr merge') Object.assign(w.pr, { state: 'MERGED', mergeCommit: { oid: w.squash } })
else if (did === 'release view' && w.release) jq(w.release)
else if (did === 'release create') w.release = { isDraft: true }
else if (did === 'release edit') w.release = { isDraft: false }
else process.exitCode = 1
fs.writeFileSync(file, JSON.stringify(w))
`
const run = (status, conclusion = '') => [{ status, conclusion, url: 'https://run/1' }]

const dirs = []
after(() => dirs.forEach(d => rmSync(d, { recursive: true, force: true })))

const FAKE_BUILD = 'build() { mkdir -p "$DIST" && echo "$2" >"$DIST/built"; }\n'

function repo(world = {}, { test: releaseTest = '' } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'release-'))
  dirs.push(dir)
  const [root, bin, origin, file] = ['repo', 'bin', 'origin.git', 'world.json'].map(p => join(dir, p))
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8', stdio: 'pipe' }).trim()
  const commit = (path, text) => {
    writeFileSync(join(root, path), text)
    git('add', '-A')
    git('commit', '-qm', path)
    return git('rev-parse', 'HEAD')
  }
  mkdirSync(bin)
  mkdirSync(join(root, 'backend/bin'), { recursive: true })
  mkdirSync(join(root, 'scripts'))
  cpSync(join(REPO, 'scripts/release.sh'), join(root, 'scripts/release.sh'))
  if (releaseTest) {
    const script = readFileSync(join(root, 'scripts/release.sh'), 'utf8')
    assert.ok(script.includes('\nbuild_tag() {'))
    writeFileSync(join(root, 'scripts/release.sh'), script.replace('\nbuild_tag() {', () => `\n${FAKE_BUILD}build_tag() {`))
    writeFileSync(join(root, 'scripts/release-test.sh'), `#!/bin/sh\n${releaseTest}\n`)
    chmodSync(join(root, 'scripts/release-test.sh'), 0o755)
  }
  cpSync(join(REPO, 'backend/bin/lib'), join(root, 'backend/bin/lib'), { recursive: true })
  symlinkSync(process.execPath, join(bin, 'node'))
  for (const [name, text] of [['gh', GH], ['npm', '#!/bin/sh\necho "npm $*" >&2\nexit 1\n'], ['docker', '#!/bin/sh\nexit ${NO_DOCKER:-0}\n']]) {
    writeFileSync(join(bin, name), text)
    chmodSync(join(bin, name), 0o755)
  }
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin])
  git('init', '-q', '-b', 'main')
  git('remote', 'add', 'origin', origin)
  commit('CHANGELOG.md', '# Changelog\n\n## [1.0.0] - 2026-01-01\n\n- old\n')
  git('switch', '-qc', 'release-v1.1.0')
  commit('CHANGELOG.md', '# Changelog\n\n## [1.1.0] - 2026-01-02\n\n- new\n\n## [1.0.0] - 2026-01-01\n\n- old\n')
  git('switch', '-q', 'main')
  const squash = commit('VERSION', '1.1.0\n')
  const later = commit('later', 'merged after the release\n')
  git('push', '-q', 'origin', 'main')
  writeFileSync(file, JSON.stringify({ calls: [], pr: null, release: null, behind: [0], squash, runs: [run('completed', 'success')], ...world }))
  const release = (args, env = {}) => {
    const r = spawnSync(join(root, 'scripts/release.sh'), args, {
      encoding: 'utf8',
      timeout: 30_000,
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, GH_WORLD: file, DOMINUS_RELEASE_POLL: '0', DOMINUS_RELEASE_REPO: 'o/r', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com', GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'tag.gpgsign', GIT_CONFIG_VALUE_0: 'false', ...env },
    })
    return { status: r.status, said: r.stdout + r.stderr, world: JSON.parse(readFileSync(file, 'utf8')) }
  }
  return { root, git, squash, later, release, tags: () => ({ here: git('tag', '-l'), pushed: git('ls-remote', '--tags', 'origin') }) }
}
const did = (world, what) => world.calls.filter(c => c.startsWith(what)).length

test('a release waits while its PR has no test run yet, then tags the merged commit and not a later one', () => {
  const r = repo({ runs: [[], run('queued'), run('in_progress'), run('completed', 'success')] })
  const { said, world } = r.release(['--resume', 'v1.1.0'])
  assert.equal(did(world, 'run list'), 4, said)
  assert.equal(did(world, 'pr merge'), 1, said)
  assert.equal(world.pr.body.trim(), '- new')
  assert.equal(r.git('rev-parse', 'v1.1.0^{commit}'), r.squash)
  assert.notEqual(r.squash, r.later)
})

test('a tag is not pushed until its build worked, and the next try picks up from there', () => {
  const r = repo()
  const first = r.release(['--resume', 'v1.1.0'])
  assert.notEqual(first.status, 0)
  assert.match(first.said, /npm ci/)
  assert.deepEqual(r.tags(), { here: 'v1.1.0', pushed: '' })
  const again = r.release(['--resume', 'v1.1.0'])
  assert.match(again.said, /npm ci/)
  assert.deepEqual([did(again.world, 'pr create'), did(again.world, 'pr merge')], [1, 1])
})

test('failed tests stop a release before it is merged or tagged, and say how to go on', () => {
  const r = repo({ runs: [run('in_progress'), run('completed', 'failure')] })
  const { status, said, world } = r.release(['--resume', 'v1.1.0'])
  assert.equal(status, 1)
  assert.match(said, /failure https:\/\/run\/1.*scripts\/release\.sh --resume v1\.1\.0/)
  assert.equal(did(world, 'pr merge'), 0)
  assert.deepEqual(r.tags(), { here: '', pushed: '' })
})

test('a release PR that fell behind main is brought up to date and tested again before it merges', () => {
  const r = repo({ pr: { url: 'https://pr/1', state: 'OPEN', headRefOid: 'abc', mergeCommit: null }, behind: [2, 2, 0] })
  const { said, world } = r.release(['--resume', 'v1.1.0'])
  const order = world.calls.map(c => c.split(' ').slice(0, 2).join(' ')).filter(c => ['pr update-branch', 'run list', 'pr merge'].includes(c))
  assert.deepEqual(order, ['pr update-branch', 'run list', 'pr merge'], said)
  assert.match(world.calls.find(c => c.startsWith('run list')), /--commit def /)
})

test('a release PR that main passes while its tests run is tested again, and one that can’t be compared never merges', () => {
  const moved = repo({ behind: [0, 1, 1, 0] }).release(['--resume', 'v1.1.0'])
  assert.deepEqual([did(moved.world, 'run list'), did(moved.world, 'pr update-branch'), did(moved.world, 'pr merge')], [2, 1, 1], moved.said)
  const unknown = repo({ behind: [] }).release(['--resume', 'v1.1.0'])
  assert.equal(did(unknown.world, 'pr merge'), 0, unknown.said)
})

test('a tag on another commit than the merged one stops the release', () => {
  const r = repo()
  r.git('tag', 'v1.1.0', r.later)
  const { status, said } = r.release(['--resume', 'v1.1.0'])
  assert.equal(status, 1)
  assert.match(said, /v1\.1\.0 is already on another commit/)
})

test('a published release is never built, uploaded or deleted again', () => {
  const r = repo({ release: { isDraft: false } })
  r.git('tag', 'v1.1.0', r.squash)
  for (const mode of ['--resume', '--publish-only']) {
    const { status, said, world } = r.release([mode, 'v1.1.0'])
    assert.equal(status, 1)
    assert.match(said, /v1\.1\.0 is already published/)
    assert.equal(did(world, 'release delete') + did(world, 'release create'), 0)
  }
  assert.equal(existsSync(join(r.root, 'dist')), false)
})

const BUILT = 'test "$(cat "$1/built")" = 1.1.0'

for (const mode of ['--resume', '--publish-only'])
  test(`${mode} publishes nothing when the build fails its release test`, () => {
    const r = repo({}, { test: `${BUILT} && exit 1` })
    if (mode === '--publish-only') r.git('tag', 'v1.1.0', r.squash)
    const { status, said, world } = r.release([mode, 'v1.1.0'])
    assert.equal(status, 1, said)
    assert.match(said, /v1\.1\.0 failed its release test, so it is not published/)
    assert.equal(did(world, 'release create') + did(world, 'release edit'), 0)
    assert.equal(r.tags().pushed, '')
  })

test('a build that passes its release test is tagged and published', () => {
  const r = repo({}, { test: BUILT })
  const { status, said, world } = r.release(['--resume', 'v1.1.0'])
  assert.equal(status, 0, said)
  assert.deepEqual([did(world, 'release create'), did(world, 'release edit')], [1, 1])
  const [create, edit] = ['release create', 'release edit'].map(what => world.calls.findIndex(c => c.startsWith(what)))
  assert.match(world.calls[create], / --draft /, 'Make the release as a draft with every file. Published at once, releases/latest could name one whose files are still uploading.')
  assert.ok(create < edit && / --draft=false$/.test(world.calls[edit]), 'Publish only after every file is uploaded.')
  assert.match(r.tags().pushed, /refs\/tags\/v1\.1\.0/)
})

test('without Docker a release stops before it touches GitHub', () => {
  const r = repo({}, { test: BUILT })
  const { status, said, world } = r.release(['--resume', 'v1.1.0'], { NO_DOCKER: '1' })
  assert.equal(status, 1)
  assert.match(said, /Docker isn't running/)
  assert.deepEqual(world.calls, [])
})

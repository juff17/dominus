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
const next = list => (list.length > 1 ? list.shift() : list[0])
const titleOf = tree => 'Fuzz ' + tree + ' with 100000 cases'
if (did === 'pr list') jq(w.pr ? [w.pr] : [])
else if (did === 'pr create') {
  w.pr = { url: 'https://pr/1', state: 'OPEN', headRefOid: 'abc', mergeCommit: null, body: fs.readFileSync(args[args.indexOf('--body-file') + 1], 'utf8') }
  console.log(w.pr.url)
} else if (did === 'pr view') jq(w.pr)
else if (did === 'run list' && args.includes('fuzz.yml')) jq(w.fuzz.filter(f => !f.isLater).map(f => ({ ...next(f.states), displayTitle: titleOf(f.tree) })))
else if (did === 'workflow run') {
  const given = name => args.find(a => a.startsWith(name + '='))?.slice(name.length + 1)
  w.fuzz.push({ tree: given('tree'), commit: given('commit'), states: w.starts })
} else if (did === 'run list') jq(next(w.runs))
else if (did === 'pr merge') Object.assign(w.pr, { state: 'MERGED', mergeCommit: { oid: w.squash } })
else if (did === 'release view' && w.release) jq(w.release)
else process.exitCode = 1
fs.writeFileSync(file, JSON.stringify(w))
`
const run = (status, conclusion = '') => [{ status, conclusion, url: 'https://run/1' }]
const state = (status, conclusion = '') => ({ status, conclusion, url: 'https://fuzz/1' })

const dirs = []
after(() => dirs.forEach(d => rmSync(d, { recursive: true, force: true })))

function repo(world = {}) {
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
  cpSync(join(REPO, 'backend/bin/lib'), join(root, 'backend/bin/lib'), { recursive: true })
  symlinkSync(process.execPath, join(bin, 'node'))
  for (const [name, text] of [['gh', GH], ['npm', '#!/bin/sh\necho "npm $*" >&2\nexit 1\n']]) {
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
  writeFileSync(file, JSON.stringify({ calls: [], pr: null, release: null, squash, runs: [run('completed', 'success')], fuzz: [], starts: [state('in_progress'), state('completed', 'success')], ...world }))
  const release = (...args) => {
    const r = spawnSync(join(root, 'scripts/release.sh'), args, {
      encoding: 'utf8',
      timeout: 30_000,
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, GH_WORLD: file, DOMINUS_RELEASE_POLL: '0', DOMINUS_RELEASE_REPO: 'o/r', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com', GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'tag.gpgsign', GIT_CONFIG_VALUE_0: 'false' },
    })
    return { status: r.status, said: r.stdout + r.stderr, world: JSON.parse(readFileSync(file, 'utf8')) }
  }
  const treeOf = ref => git('rev-parse', `${ref}^{tree}`)
  const setWorld = change => writeFileSync(file, JSON.stringify(Object.assign(JSON.parse(readFileSync(file, 'utf8')), change)))
  return { root, git, squash, later, release, treeOf, setWorld, tags: () => ({ here: git('tag', '-l'), pushed: git('ls-remote', '--tags', 'origin') }) }
}
const did = (world, what) => world.calls.filter(c => c.startsWith(what)).length

test('a release waits while its PR has no test run yet, then tags the merged commit and not a later one', () => {
  const r = repo({ runs: [[], run('queued'), run('in_progress'), run('completed', 'success')] })
  const { said, world } = r.release('--resume', 'v1.1.0')
  assert.equal(world.calls.filter(c => c.startsWith('run list') && c.includes('tests.yml')).length, 4, said)
  assert.equal(did(world, 'pr merge'), 1, said)
  assert.equal(world.pr.body.trim(), '- new')
  assert.equal(r.git('rev-parse', 'v1.1.0^{commit}'), r.squash)
  assert.notEqual(r.squash, r.later)
})

test('a tag is not pushed until its build worked, and the next try picks up from there', () => {
  const r = repo()
  const first = r.release('--resume', 'v1.1.0')
  assert.notEqual(first.status, 0)
  assert.match(first.said, /npm ci/)
  assert.deepEqual(r.tags(), { here: 'v1.1.0', pushed: '' })
  const again = r.release('--resume', 'v1.1.0')
  assert.match(again.said, /npm ci/)
  assert.deepEqual([did(again.world, 'pr create'), did(again.world, 'pr merge')], [1, 1])
})

test('failed tests stop a release before it is merged or tagged, and say how to go on', () => {
  const r = repo({ runs: [run('in_progress'), run('completed', 'failure')] })
  const { status, said, world } = r.release('--resume', 'v1.1.0')
  assert.equal(status, 1)
  assert.match(said, /failure https:\/\/run\/1.*scripts\/release\.sh --resume v1\.1\.0/)
  assert.equal(did(world, 'pr merge'), 0)
  assert.deepEqual(r.tags(), { here: '', pushed: '' })
})

test('a tag on another commit than the merged one stops the release', () => {
  const r = repo()
  r.git('tag', 'v1.1.0', r.later)
  const { status, said } = r.release('--resume', 'v1.1.0')
  assert.equal(status, 1)
  assert.match(said, /v1\.1\.0 is already on another commit/)
})

test('a published release is never built, uploaded or deleted again', () => {
  const r = repo({ release: { isDraft: false } })
  r.git('tag', 'v1.1.0', r.squash)
  for (const mode of ['--resume', '--publish-only']) {
    const { status, said, world } = r.release(mode, 'v1.1.0')
    assert.equal(status, 1)
    assert.match(said, /v1\.1\.0 is already published/)
    assert.equal(did(world, 'release delete') + did(world, 'release create'), 0)
  }
  assert.equal(existsSync(join(r.root, 'dist')), false)
})

test('a release starts a fuzz run on its PR’s code and on the merged code, waits for each, and only then tags', () => {
  const r = repo()
  const { said, world } = r.release('--resume', 'v1.1.0')
  assert.deepEqual(world.fuzz.map(f => [f.commit, f.tree]), [[r.git('rev-parse', 'release-v1.1.0'), r.treeOf('release-v1.1.0')], [r.squash, r.treeOf(r.squash)]], said)
  assert.ok(world.calls.findLastIndex(c => c.startsWith('workflow run')) > world.calls.findIndex(c => c.startsWith('pr merge')))
  assert.equal(r.tags().here, 'v1.1.0')
})

test('merged code that is the PR’s code to the byte isn’t fuzzed twice', () => {
  const r = repo()
  r.git('switch', '-q', 'release-v1.1.0')
  r.git('commit', '-q', '--allow-empty', '-m', 'same')
  r.setWorld({ squash: r.git('rev-parse', 'HEAD~1') })
  assert.equal(r.release('--resume', 'v1.1.0').world.fuzz.length, 1)
})

test('a fuzz run that failed or was cut off stops a release before it is merged or tagged, even when another one passed', () => {
  for (const conclusion of ['failure', 'cancelled', 'timed_out']) {
    const r = repo()
    const tree = r.treeOf('release-v1.1.0')
    r.setWorld({ fuzz: [{ tree, states: [state('completed', 'success')] }, { tree, states: [state('completed', conclusion)] }] })
    const { status, said, world } = r.release('--resume', 'v1.1.0')
    assert.equal(status, 1)
    assert.match(said, new RegExp(`didn't pass \\(${conclusion} https://fuzz/1\\), so nothing is published`))
    assert.equal(did(world, 'pr merge') + did(world, 'workflow run'), 0)
    assert.deepEqual(r.tags(), { here: '', pushed: '' })
  }
})

test('a fuzz run on other code doesn’t count, and publishing again needs one too', () => {
  const r = repo({ fuzz: [{ tree: 'a'.repeat(40), states: [state('completed', 'success')] }], starts: [state('completed', 'failure')] })
  r.git('tag', 'v1.1.0', r.squash)
  const { status, said, world } = r.release('--publish-only', 'v1.1.0')
  assert.equal(status, 1)
  assert.match(said, /nothing is published/)
  assert.equal(world.fuzz.at(-1).tree, r.treeOf(r.squash))
  assert.equal(did(world, 'release create'), 0)
  assert.equal(r.tags().pushed, '')
})

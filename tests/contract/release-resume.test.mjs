import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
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
else if (args[1] === 'repos/o/r/actions/workflows/release.yml/runs?branch=v1.1.0&per_page=1') {
  const shown = w.releases.length > 1 ? w.releases.shift() : w.releases[0]
  if (shown === 'down') process.exitCode = 1
  else jq({ workflow_runs: shown })
}
else if (did === 'run list') jq(w.runs.length > 1 ? w.runs.shift() : w.runs[0])
else if (did === 'pr update-branch') w.pr.headRefOid = 'def'
else if (did === 'pr merge') Object.assign(w.pr, { state: 'MERGED', mergeCommit: { oid: w.squash } })
else if (did === 'release list' && w.published === 'down') process.exitCode = 1
else if (did === 'release list') jq(w.live && w.calls.filter(c => c.startsWith('release list')).length > 1 ? [{ tagName: 'v1.1.0', isDraft: false }] : w.published)
else if ((did === 'run rerun' && !w.noRerun) || did === 'workflow run') w.releases.shift()
else process.exitCode = 1
fs.writeFileSync(file, JSON.stringify(w))
`
const run = (status, conclusion = '') => [{ status, conclusion, url: 'https://run/1' }]
const build = (status, conclusion = '', { id = 7, attempt = 1 } = {}) => [{ id, run_attempt: attempt, status, conclusion, html_url: `https://release/${id}` }]
const PASSES = [[], build('completed', 'success')]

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
  for (const f of ['scripts/release.sh', 'scripts/release-version.sh']) cpSync(join(REPO, f), join(root, f))
  mkdirSync(join(root, 'scripts/changelog'))
  cpSync(join(REPO, 'scripts/changelog/section.sh'), join(root, 'scripts/changelog/section.sh'))
  cpSync(join(REPO, 'backend/bin/lib'), join(root, 'backend/bin/lib'), { recursive: true })
  symlinkSync(process.execPath, join(bin, 'node'))
  for (const [name, text] of [['gh', GH], ['npm', '#!/bin/sh\necho "npm $*" >&2\nexit 1\n'], ['docker', '#!/bin/sh\necho "docker $*" >&2\nexit 1\n']]) {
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
  writeFileSync(file, JSON.stringify({ calls: [], pr: null, published: [{ tagName: 'v1.0.0', isDraft: false }], releases: PASSES, behind: [0], squash, runs: [run('completed', 'success')], ...world }))
  const release = (args, wait = '20') => {
    const r = spawnSync(join(root, 'scripts/release.sh'), args, {
      encoding: 'utf8',
      timeout: 30_000,
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, GH_WORLD: file, DOMINUS_RELEASE_POLL: '0', DOMINUS_RELEASE_START_WAIT: wait, DOMINUS_RELEASE_REPO: 'o/r', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com', GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'tag.gpgsign', GIT_CONFIG_VALUE_0: 'false' },
    })
    return { status: r.status, said: r.stdout + r.stderr, world: JSON.parse(readFileSync(file, 'utf8')) }
  }
  return { root, git, squash, later, release, tags: () => ({ here: git('tag', '-l'), pushed: git('ls-remote', '--tags', 'origin') }) }
}
const did = (world, what) => world.calls.filter(c => c.startsWith(what)).length

test('a release waits while its PR has no test run yet, then tags the merged commit and not a later one', () => {
  const r = repo({ runs: [[], run('queued'), run('in_progress'), run('completed', 'success')] })
  const { said, world } = r.release(['--resume', 'v1.1.0'])
  assert.equal(did(world, 'run list --repo o/r --workflow tests.yml'), 4, said)
  assert.equal(did(world, 'pr merge'), 1, said)
  assert.equal(world.pr.body.trim(), '- new')
  assert.equal(r.git('rev-parse', 'v1.1.0^{commit}'), r.squash)
  assert.notEqual(r.squash, r.later)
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
  assert.deepEqual([did(moved.world, 'run list --repo o/r --workflow tests.yml'), did(moved.world, 'pr update-branch'), did(moved.world, 'pr merge')], [2, 1, 1], moved.said)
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

test('a published release is never started again', () => {
  const r = repo({ published: [{ tagName: 'v1.1.0', isDraft: false }] })
  r.git('push', '-q', 'origin', `${r.squash}:refs/tags/v1.1.0`)
  for (const mode of ['--resume', '--publish-only']) {
    const { status, said, world } = r.release([mode, 'v1.1.0'])
    assert.equal(status, 1)
    assert.match(said, /v1\.1\.0 is already published/)
    assert.equal(did(world, 'run rerun') + did(world, 'workflow run'), 0)
  }
})

test('a draft that a stopped upload left does not block a release, and an unreadable list does', () => {
  const draft = repo({ published: [{ tagName: 'v1.1.0', isDraft: true }] }).release(['--resume', 'v1.1.0'])
  assert.equal(draft.status, 0, draft.said)
  const down = repo({ published: 'down' }).release(['--resume', 'v1.1.0'])
  assert.equal(down.status, 1)
  assert.match(down.said, /couldn't read the releases from GitHub/)
  assert.equal(did(down.world, 'pr merge'), 0)
})

test('a release pushes its tag and waits for the workflow, with no build, test or upload here', () => {
  const r = repo({ releases: [[], build('queued'), build('in_progress'), build('completed', 'success')] })
  const { status, said, world } = r.release(['--resume', 'v1.1.0'])
  assert.equal(status, 0, said)
  assert.match(said, /https:\/\/release\/7[\s\S]*Live: /)
  assert.match(r.tags().pushed, /refs\/tags\/v1\.1\.0/)
  assert.doesNotMatch(said, /(npm|docker) /)
  assert.deepEqual([did(world, 'release create'), did(world, 'release edit'), did(world, 'run rerun'), did(world, 'workflow run')], [0, 0, 0, 0])
})

test('a failed workflow stops the release with the link to its run and both ways on', () => {
  const { status, said, world } = repo({ releases: [[], build('completed', 'failure')] }).release(['--resume', 'v1.1.0'])
  assert.equal(status, 1)
  assert.match(said, /failure.*nothing published: https:\/\/release\/7/)
  assert.match(said, /scripts\/release\.sh --publish-only v1\.1\.0/)
  assert.match(said, /release the next version/)
  assert.doesNotMatch(said, /Live: /)
  assert.equal(did(world, 'run rerun'), 0, 'a run that fails while it is watched is not retried by itself')
})

for (const mode of ['--resume', '--publish-only']) {
  const stopped = world => {
    const r = repo(world)
    if (mode === '--publish-only') r.git('push', '-q', 'origin', `${r.squash}:refs/tags/v1.1.0`)
    return r.release([mode, 'v1.1.0'])
  }

  test(`${mode} starts the failed jobs again and ignores the attempt that failed`, () => {
    const failed = build('completed', 'failure')
    const { status, said, world } = stopped({ releases: [failed, failed, failed, build('completed', 'success', { attempt: 2 })] })
    assert.equal(status, 0, said)
    assert.equal(world.calls.find(c => c.startsWith('run rerun')), 'run rerun 7 --repo o/r --failed')
    assert.equal(did(world, 'workflow run'), 0)
  })

  test(`${mode} starts a new run when GitHub no longer reruns the old one`, () => {
    const { status, said, world } = stopped({ noRerun: true, releases: [build('completed', 'failure'), build('completed', 'failure'), build('completed', 'success', { id: 8 })] })
    assert.equal(status, 0, said)
    assert.equal(world.calls.find(c => c.startsWith('workflow run')), 'workflow run release.yml --repo o/r --ref v1.1.0')
  })

  test(`${mode} follows a run that is still going`, () => {
    const { status, said, world } = stopped({ releases: [build('in_progress'), build('completed', 'success')] })
    assert.equal(status, 0, said)
    assert.equal(did(world, 'run rerun') + did(world, 'workflow run'), 0)
  })
}

test('a failed second run of a release that is live is not reported as a failure', () => {
  const { status, said } = repo({ live: true, releases: [[], build('completed', 'failure', { id: 8 })] }).release(['--resume', 'v1.1.0'])
  assert.equal(status, 0, said)
  assert.match(said, /Live, though its newest run ended in failure/)
})

test('runs that can’t be read never start a second one', () => {
  const { status, said, world } = repo({ releases: [[], 'down', 'down', build('completed', 'success')] }).release(['--resume', 'v1.1.0'], '0')
  assert.equal(status, 0, said)
  assert.equal(did(world, 'workflow run'), 0)
})

test('a tag that started no run gets one, and only one', () => {
  const { status, said, world } = repo({ releases: [[], []] }).release(['--resume', 'v1.1.0'], '0')
  assert.equal(status, 1)
  assert.match(said, /no new release run of v1\.1\.0/)
  assert.equal(did(world, 'workflow run'), 1)
})

test('--publish-only refuses a tag that GitHub does not have', () => {
  const r = repo()
  r.git('tag', 'v1.1.0', r.squash)
  const { status, said, world } = r.release(['--publish-only', 'v1.1.0'])
  assert.equal(status, 1)
  assert.match(said, /couldn't find the tag v1\.1\.0 on GitHub/)
  assert.equal(did(world, 'workflow run'), 0)
})

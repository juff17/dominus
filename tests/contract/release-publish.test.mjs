import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { parse } from 'yaml'

import { REPO } from '../harness.mjs'

const GH = `#!/usr/bin/env node
const fs = require('node:fs')
const { execFileSync } = require('node:child_process')
const w = JSON.parse(fs.readFileSync(process.env.GH_WORLD, 'utf8'))
const args = process.argv.slice(2)
w.calls.push(args.join(' '))
const did = args[1]
if (w.fails === did) process.exitCode = 1
else if (did === 'list') process.stdout.write(execFileSync('jq', ['-r', args[args.indexOf('--jq') + 1]], { input: JSON.stringify(w.releases) }))
else if (did === 'delete') w.releases = w.releases.filter(r => r.tagName !== args[2])
else if (did === 'edit') w.releases.at(-1).isDraft = false
if (w.lost === did) {
  w.releases.at(-1).isDraft = false
  process.exitCode = 1
}
if (did === 'create') {
  w.releases.push({ tagName: args[2], isDraft: true })
  w.notes = fs.readFileSync(args[args.indexOf('--notes-file') + 1], 'utf8')
}
fs.writeFileSync(process.env.GH_WORLD, JSON.stringify(w))
`
const OLDER = { tagName: 'v1.0.0', isDraft: false }
const dirs = []
after(() => dirs.forEach(d => rmSync(d, { recursive: true, force: true })))

function publish(args, world = {}, GITHUB_ACTIONS = 'true') {
  const root = mkdtempSync(join(tmpdir(), 'release-publish-'))
  dirs.push(root)
  for (const dir of ['scripts/changelog', 'bin', 'dist']) mkdirSync(join(root, dir), { recursive: true })
  for (const f of ['scripts/release-publish.sh', 'scripts/changelog/section.sh']) cpSync(join(REPO, f), join(root, f))
  writeFileSync(join(root, 'VERSION'), '1.1.0\n')
  writeFileSync(join(root, 'CHANGELOG.md'), '# Changelog\n\n## [1.1.0] - 2026-01-02\n\n- new\n\n## [1.0.0] - 2026-01-01\n\n- old\n')
  writeFileSync(join(root, 'bin/gh'), GH)
  chmodSync(join(root, 'bin/gh'), 0o755)
  const file = join(root, 'world.json')
  writeFileSync(file, JSON.stringify({ calls: [], releases: [OLDER], ...world }))
  const r = spawnSync(join(root, 'scripts/release-publish.sh'), args, { cwd: root, encoding: 'utf8', timeout: 30_000, env: { ...process.env, PATH: `${join(root, 'bin')}:${process.env.PATH}`, GH_WORLD: file, DOMINUS_RELEASE_REPO: 'o/r', GITHUB_ACTIONS } })
  const after = JSON.parse(readFileSync(file, 'utf8'))
  return { status: r.status, said: r.stdout + r.stderr, ...after, did: after.calls.map(c => c.split(' ')[1]).filter(c => c !== 'list') }
}
const release = isDraft => ({ releases: [OLDER, { tagName: 'v1.1.0', isDraft }] })

test('a release is a draft until every file is uploaded', () => {
  const r = publish(['v1.1.0', 'dist'])
  assert.equal(r.status, 0, r.said)
  assert.deepEqual(r.did, ['create', 'edit'])
  const create = r.calls.find(c => c.startsWith('release create')) ?? ''
  assert.match(create, / --draft /, 'Make the release as a draft with every file. Published at once, releases/latest could name one whose files are still uploading.')
  assert.match(create, / --verify-tag /, 'Without --verify-tag, gh makes a missing tag itself.')
  assert.match(create, / dist\/dominus-1\.1\.0-linux-x64\.tar\.gz dist\/SHA256SUMS dist\/latest\.json dist\/install\.sh$/)
  assert.match(r.calls.at(-1) ?? '', / --draft=false$/)
  assert.equal(r.notes.trim(), '- new')
})

test('only the workflow can publish, not a PC', () => {
  const r = publish(['v1.1.0', 'dist'], {}, '')
  assert.equal(r.status, 1)
  assert.match(r.said, /only \.github\/workflows\/release\.yml publishes/)
  assert.deepEqual(r.calls, [])
})

test('a published release is refused by the build’s check and by the upload', () => {
  for (const args of [['--check', 'v1.1.0'], ['v1.1.0', 'dist']]) {
    const r = publish(args, release(false))
    assert.equal(r.status, 1)
    assert.match(r.said, /v1\.1\.0 is already published/)
    assert.deepEqual(r.did, [])
  }
})

test('releases that can’t be read count as a failure, not as unpublished', () => {
  const r = publish(['v1.1.0', 'dist'], { fails: 'list' })
  assert.equal(r.status, 1)
  assert.deepEqual(r.did, [])
})

test('a tag that is not this checkout’s version is refused', () => {
  assert.equal(publish(['--check', 'v1.1.0']).status, 0)
  assert.match(publish(['--check', 'v1.2.0']).said, /v1\.2\.0 is on a commit whose VERSION is 1\.1\.0/)
  assert.match(publish(['--check', 'main']).said, /not a version tag: main/)
})

test('a draft that a stopped try left is replaced, and a failed upload leaves none', () => {
  assert.deepEqual(publish(['v1.1.0', 'dist'], release(true)).did, ['delete', 'create', 'edit'])
  for (const fails of ['create', 'edit']) {
    const r = publish(['v1.1.0', 'dist'], { fails })
    assert.equal(r.status, 1, fails)
    assert.deepEqual(r.releases, [OLDER], fails)
  }
})

test('a release that went live counts as published even when GitHub’s answer got lost', () => {
  const r = publish(['v1.1.0', 'dist'], { lost: 'edit' })
  assert.equal(r.status, 0, r.said)
  assert.equal(r.releases.at(-1).isDraft, false)
})

const { on, permissions, concurrency, jobs } = parse(readFileSync(join(REPO, '.github/workflows/release.yml'), 'utf8'))
const steps = Object.entries(jobs).flatMap(([job, { steps }]) => steps.map(s => ({ job, ...s })))

test('the workflow builds once, tests that build and publishes only what passed', () => {
  assert.deepEqual(on.push, { tags: ['v[0-9]+.[0-9]+.[0-9]+'] })
  assert.deepEqual([jobs.test.needs, jobs.publish.needs], ['build', 'test'])
  assert.deepEqual(steps.filter(s => /release-build\.sh$|release-test\.sh|release-publish\.sh "/.test(s.run ?? '')).map(s => s.job), ['build', 'test', 'publish'])
  assert.equal(jobs.test.steps.at(-1).run, 'scripts/release-test.sh dist')
  const loose = [...Object.entries(jobs).filter(([name]) => name !== 'build').map(([job, j]) => ({ job, ...j })), ...steps].filter(s => s.if || s['continue-on-error'])
  assert.deepEqual(loose.map(s => s.job), [], 'With a condition or continue-on-error, a build that failed its release test could be published.')
  const moved = steps.filter(s => /(up|down)load-artifact@/.test(s.uses ?? ''))
  assert.deepEqual(moved.map(s => [s.job, s.with.name]), [['build', 'release'], ['test', 'release'], ['publish', 'release']])
})

test('the workflow can be started again by hand, for a tag only, one run at a time, and checks the tag before it builds', () => {
  assert.deepEqual(Object.keys(on).sort(), ['push', 'workflow_dispatch'])
  assert.equal(jobs.build.if, "github.ref_type == 'tag'")
  assert.deepEqual(concurrency, { group: 'release-${{ github.ref }}' })
  const [check, build] = [/release-publish\.sh --check "\$TAG"$/, /release-build\.sh$/].map(re => jobs.build.steps.findIndex(s => re.test(s.run ?? '')))
  assert.ok(check >= 0 && check < build)
})

test('files that changed since the test are not published', () => {
  const dist = mkdtempSync(join(tmpdir(), 'release-sums-'))
  dirs.push(dist)
  for (const f of ['dominus.tar.gz', 'latest.json']) writeFileSync(join(dist, f), f)
  const output = join(dist, '..', `${dist.split('/').at(-1)}-output`)
  dirs.push(output)
  const run = (script, env) => spawnSync('bash', ['-e', '-c', script], { cwd: dist, encoding: 'utf8', env: { ...process.env, ...env } })
  assert.equal(run(jobs.test.steps.find(s => s.id === 'sums').run, { GITHUB_OUTPUT: output }).status, 0)
  const SUMS = /^sums<<END\n([\s\S]*)\nEND\n$/.exec(readFileSync(output, 'utf8'))?.[1] ?? ''
  assert.equal(SUMS.split('\n').length, 2)
  const at = jobs.publish.steps.findIndex(s => s.env?.SUMS)
  assert.ok(at > 0 && at < jobs.publish.steps.findIndex(s => /release-publish/.test(s.run ?? '')))
  assert.equal(run(jobs.publish.steps[at].run, { SUMS }).status, 0)
  writeFileSync(join(dist, 'dominus.tar.gz'), 'another build')
  assert.notEqual(run(jobs.publish.steps[at].run, { SUMS }).status, 0)
})

test('only the job that publishes can write', () => {
  assert.deepEqual(permissions, { contents: 'read' })
  assert.deepEqual(Object.entries(jobs).filter(([, j]) => j.permissions).map(([name, j]) => [name, j.permissions]), [['publish', { contents: 'write' }]])
  assert.deepEqual(steps.filter(s => JSON.stringify(s).includes('secrets.')), [])
})

import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, test } from 'node:test'

import { REPO } from '../harness.mjs'

const GH = `#!/usr/bin/env node
const fs = require('node:fs')
const { execFileSync } = require('node:child_process')
const args = process.argv.slice(2)
const value = name => args[args.indexOf(name) + 1]
const has = name => args.includes(name)
const runs = JSON.parse(fs.readFileSync(process.env.GH_RUNS, 'utf8'))
const tag = /release\\.yml\\/runs\\?branch=([^&]+)/.exec(args[1])?.[1]
if (tag) {
  const pushed = execFileSync('git', ['ls-remote', '--tags', 'origin', tag], { encoding: 'utf8' })
  process.stdout.write(pushed ? '7 1 completed https://release/7 success' : '')
  process.exit(0)
}
if (args.slice(0, 2).join(' ') !== 'run list') process.exit(1)
const shown = runs.filter(r => (!has('--commit') || r.headSha === value('--commit')) && (!has('--event') || r.event === value('--event')))
process.stdout.write(execFileSync('jq', ['-r', value('--jq')], { input: JSON.stringify(shown) }))
`

const dirs = []
after(() => dirs.forEach(d => rmSync(d, { recursive: true, force: true })))

function repo({ version = '0.4.6', plugin = version, runs = head => [run(head)], branch = 'main', tests = 'fail' } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'release-start-'))
  dirs.push(dir)
  const [root, bin, origin, file] = ['repo', 'bin', 'origin.git', 'runs.json'].map(p => join(dir, p))
  const write = (path, text, mode = 0o644) => {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, text)
    chmodSync(path, mode)
  }
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8', stdio: 'pipe' }).trim()
  for (const path of ['scripts', 'backend/bin/lib']) cpSync(join(REPO, path), join(root, path), { recursive: true })
  const versioned = v => `${JSON.stringify({ version: v }, null, 2)}\n`
  write(join(root, 'VERSION'), `${version}\n`)
  write(join(root, 'desktop/package.json'), versioned(version))
  write(join(root, 'desktop/package-lock.json'), `${JSON.stringify({ version, packages: { '': { version } } }, null, 2)}\n`)
  for (const p of ['dominus/.claude-plugin', 'diagram-pane/.claude-plugin', 'antigravity']) write(join(root, 'plugins', p, 'plugin.json'), versioned(plugin))
  write(join(root, 'CHANGELOG.md'), '# Changelog\n\n## [0.4.6] - 2026-01-01\n\n### Fixed\n- **Old.** Old.\n')
  write(join(root, 'changelog.d/new.md'), '### Fixed\n- **New.** New.\n')
  write(join(root, 'test.sh'), tests === 'pass' ? '#!/bin/sh\n' : '#!/bin/sh\necho "FAILED: api"\necho "  ✖ the board loads (tests/e2e/api.test.mjs)"\nexit 1\n', 0o755)
  write(join(bin, 'gh'), GH, 0o755)
  symlinkSync(process.execPath, join(bin, 'node'))
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin])
  git('init', '-q', '-b', 'main')
  git('remote', 'add', 'origin', origin)
  git('add', '-A')
  git('commit', '-qm', 'one')
  git('push', '-q', 'origin', 'main')
  if (branch !== 'main') {
    git('switch', '-qc', branch)
    git('push', '-q', 'origin', branch)
  }
  writeFileSync(file, JSON.stringify(runs(git('rev-parse', 'HEAD'))))
  const release = (...args) => {
    const r = spawnSync(join(root, 'scripts/release.sh'), args, { cwd: root, encoding: 'utf8', timeout: 30_000, env: { ...process.env, DOMINUS_RELEASE_POLL: '0', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com', GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_0: 'tag.gpgsign', GIT_CONFIG_VALUE_0: 'false', GIT_CONFIG_KEY_1: 'commit.gpgsign', GIT_CONFIG_VALUE_1: 'false', PATH: `${bin}:${process.env.PATH}`, GH_RUNS: file, DOMINUS_RELEASE_REPO: 'o/r' } })
    return { status: r.status, said: r.stdout + r.stderr }
  }
  return { root, origin, git, release, version: () => readFileSync(join(root, 'VERSION'), 'utf8').trim() }
}
const run = (headSha, more = {}) => ({ headSha, event: 'workflow_dispatch', status: 'completed', conclusion: 'success', url: 'https://run/1', ...more })
const OLD = 'f'.repeat(40)

test('a release refuses a commit with no green full run of its own, and says how to start one', () => {
  const cases = {
    'only an older commit has one': () => [run(OLD)],
    'only a push run, which skips suites': head => [run(head, { event: 'push' })],
    'it is still running': head => [run(head, { status: 'in_progress', conclusion: '' })],
  }
  for (const [why, runs] of Object.entries(cases)) {
    const { status, said } = repo({ runs }).release('patch')
    assert.equal(status, 1, why)
    assert.match(said, /gh workflow run tests\.yml --ref main/, why)
    assert.doesNotMatch(said, /==> Tests/, why)
  }
})

test('a red run on the commit stops a release even when a full run passed', () => {
  for (const event of ['push', 'schedule']) {
    const { status, said } = repo({ runs: head => [run(head, { event, conclusion: 'failure', url: 'https://run/red' }), run(head)] }).release('patch')
    assert.equal(status, 1, event)
    assert.match(said, /https:\/\/run\/red/, event)
    assert.doesNotMatch(said, /==> Tests/, event)
  }
})

test('patch, minor and major pick a version past a plugin that is ahead of VERSION', () => {
  for (const [want, next] of [['patch', '0.4.13'], ['minor', '0.5.0'], ['major', '1.0.0']]) {
    const { said } = repo({ plugin: '0.4.12' }).release(want)
    assert.match(said, new RegExp(`==> Dominus 0\\.4\\.6 -> ${next.replaceAll('.', '\\.')}\\n`), want)
  }
  assert.match(repo({ plugin: '0.4.12' }).release('0.4.7').said, /isn't newer than the dominus plugin \(0\.4\.12\)/)
})

test('when the tests fail, the last lines name them and nothing is changed', () => {
  const r = repo()
  const { status, said } = r.release('patch')
  assert.equal(status, 1)
  assert.match(said, /✖ the board loads \(tests\/e2e\/api\.test\.mjs\)\nrelease: the tests above failed: nothing was committed\n$/)
  assert.equal(r.version(), '0.4.6')
  assert.equal(r.git('status', '--porcelain'), '')
})

test('a hotfix pushes its branch and tag, and the same workflow publishes it', () => {
  const r = repo({ branch: 'release-0.4', tests: 'pass' })
  const { status, said } = r.release('patch')
  assert.equal(status, 0, said)
  assert.match(said, /https:\/\/release\/7[\s\S]*Live: .*v0\.4\.7/)
  const pushed = r.git('ls-remote', 'origin', 'refs/heads/release-0.4', 'refs/tags/v0.4.7^{}').split('\n').map(l => l.split('\t')[0])
  assert.deepEqual(pushed, [r.git('rev-parse', 'HEAD'), r.git('rev-parse', 'HEAD')])
})

test('a hotfix whose branch GitHub refuses pushes no tag either', () => {
  const r = repo({ branch: 'release-0.4', tests: 'pass' })
  writeFileSync(join(r.origin, 'hooks/update'), '#!/bin/sh\ncase $1 in refs/heads/*) exit 1 ;; esac\n', { mode: 0o755 })
  const { status, said } = r.release('patch')
  assert.equal(status, 1)
  assert.match(said, /git push --atomic origin release-0\.4 v0\.4\.7, then scripts\/release\.sh --publish-only v0\.4\.7/)
  assert.equal(r.git('ls-remote', '--tags', 'origin'), '')
})

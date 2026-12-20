import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { REPO } from '../harness.mjs'

const GH = `#!/usr/bin/env bash
for a in "$@"; do
  case $a in
    */workflows/tests.yml/runs) exec cat "$FAKE/runs.json" ;;
    */runs/1/jobs*) exec cat "$FAKE/jobs.json" ;;
  esac
done
exit 1
`

function world(t) {
  const dir = mkdtempSync(join(tmpdir(), 'ci-tested-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const repo = join(dir, 'repo')
  mkdirSync(repo)
  writeFileSync(join(dir, 'gh'), GH)
  chmodSync(join(dir, 'gh'), 0o755)
  const who = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' }
  const env = { ...process.env, ...who, FAKE: dir, PATH: `${dir}:${process.env.PATH}` }
  const git = (...args) => execFileSync('git', args, { cwd: repo, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  const commit = (file, text) => {
    writeFileSync(join(repo, file), text)
    git('add', file)
    git('commit', '-qm', `${file} ${text.length}`)
    return git('rev-parse', 'HEAD')
  }
  const mergeOf = (base, head, tree = git('merge-tree', '--write-tree', base, head)) => git('commit-tree', tree, '-p', base, '-p', head, '-m', 'merge')
  git('init', '-qb', 'main')
  git('remote', 'add', 'origin', repo)
  commit('shared', 'one\ntwo\nthree\n')
  git('checkout', '-qb', 'pr')
  commit('a', 'a')
  const old = commit('b', 'b')
  git('checkout', '-q', 'main')
  const base = commit('c', 'c')
  git('checkout', '-q', 'pr')
  const passed = (head, sha, step = `Pipeline for ${sha}`) => {
    writeFileSync(join(dir, 'runs.json'), JSON.stringify({ workflow_runs: head ? [{ id: 1, head_sha: head }] : [] }))
    writeFileSync(join(dir, 'jobs.json'), JSON.stringify({ jobs: [{ name: 'lint', steps: [{ name: 'x' }] }, { name: 'changes', steps: [{ name: 'Set up job' }, { name: step }] }] }))
  }
  const tested = (extra = {}) => {
    git('checkout', '-q', '--detach', mergeOf(git('rev-parse', 'main'), git('rev-parse', 'pr')))
    const out = join(dir, 'out')
    rmSync(out, { force: true })
    execFileSync(join(REPO, 'scripts/ci-tested.sh'), { cwd: repo, env: { ...env, GITHUB_OUTPUT: out, REPO: 'o/r', BRANCH: 'pr', EVENT: 'pull_request', RUN_ATTEMPT: '1', ...extra }, stdio: 'ignore' })
    git('checkout', '-q', 'pr')
    return readFileSync(out, 'utf8').trim() === 'tested=true'
  }
  passed(old, mergeOf(base, old))
  return { git, commit, mergeOf, passed, tested, old, base }
}

test('a clean rebase onto the base its passing run already merged with reuses that run', t => {
  const w = world(t)
  w.git('rebase', '-q', 'main')
  assert.equal(w.tested(), true)
})

test('a re-run by hand, and a push to main, run everything', t => {
  const w = world(t)
  w.git('rebase', '-q', 'main')
  assert.equal(w.tested({ RUN_ATTEMPT: '2' }), false)
  assert.equal(w.tested({ EVENT: 'push' }), false)
})

test('a clean rebase onto a base that moved since the passing run runs everything', t => {
  const w = world(t)
  w.git('checkout', '-q', 'main')
  w.commit('d', 'd')
  w.git('checkout', '-q', 'pr')
  w.git('rebase', '-q', 'main')
  assert.equal(w.tested(), false)
})

test('a rebase with a fix commit on top, even an empty one, runs everything', t => {
  const w = world(t)
  w.git('rebase', '-q', 'main')
  w.git('commit', '-q', '--allow-empty', '-m', 'again')
  assert.equal(w.tested(), false)
  w.commit('fix', 'fix')
  assert.equal(w.tested(), false)
})

test('a rebase that changed a commit runs everything', t => {
  const w = world(t)
  w.git('rebase', '-q', 'main')
  writeFileSync(join(w.git('rev-parse', '--show-toplevel'), 'b'), 'resolved')
  w.git('commit', '-qa', '--amend', '--no-edit')
  assert.equal(w.tested(), false)
})

test('a conflicted rebase runs everything, even when a run claims its tree', t => {
  const w = world(t)
  w.git('checkout', '-q', 'main')
  const base = w.commit('a', 'theirs')
  w.git('checkout', '-q', 'pr')
  assert.throws(() => w.git('rebase', '-q', 'main'))
  writeFileSync(join(w.git('rev-parse', '--show-toplevel'), 'a'), 'both')
  w.git('add', 'a')
  w.git('-c', 'core.editor=true', 'rebase', '--continue')
  w.passed(w.old, w.mergeOf(base, w.old, w.git('rev-parse', 'pr^{tree}')))
  assert.equal(w.tested(), false)
})

test('a branch that was not rebased runs everything', t => {
  const w = world(t)
  assert.equal(w.tested(), false)
  w.commit('e', 'e')
  assert.equal(w.tested(), false)
})

test('no passing run, a run that names no commit or a commit of another head runs everything', t => {
  const w = world(t)
  w.git('rebase', '-q', 'main')
  w.passed('', '')
  assert.equal(w.tested(), false)
  w.passed(w.old, '', 'Run ./scripts/ci-changes.sh')
  assert.equal(w.tested(), false)
  w.passed(w.old, w.mergeOf(w.base, w.git('rev-parse', `${w.old}^`)))
  assert.equal(w.tested(), false)
})

test('every job that skips on an earlier pass waits for the changes job, and secrets and audit never skip', () => {
  const jobs = readFileSync(join(REPO, '.github/workflows/tests.yml'), 'utf8').split('\njobs:\n')[1].split(/\n(?= {2}[a-z]+:\n)/)
  const name = job => job.trim().split(':')[0]
  const skips = jobs.filter(j => j.includes("needs.changes.outputs.tested != 'true'"))
  assert.deepEqual(jobs.filter(j => !skips.includes(j)).map(name), ['changes', 'secrets', 'audit'])
  for (const j of skips) assert.match(j, /\n {4}needs: changes\n/, name(j))
})

const WORKFLOW = readFileSync(join(REPO, '.github/workflows/tests.yml'), 'utf8')
const workflowJobs = () =>
  WORKFLOW.split('\njobs:\n')[1]
    .split(/\n(?= {2}[a-z]+:\n)/)
    .map(job => ({ name: job.trim().split(':')[0], steps: job.split(/\n {6}- /).slice(1) }))

test('every CI job refreshes the apt lists before it installs from them, since stale lists name versions the mirror no longer has', () => {
  const installing = workflowJobs().filter(j => j.steps.some(s => /\bapt-get install\b/.test(s)))
  assert.ok(installing.length > 0, 'no job installs apt packages, so this check checks nothing')
  for (const job of installing) {
    const install = job.steps.findIndex(s => /\bapt-get install\b/.test(s))
    const update = job.steps.findIndex(s => /\bsudo apt-get update\b/.test(s))
    assert.ok(
      update >= 0 && update < install,
      `${job.name}: A CI job installs apt packages without refreshing the lists first. Run sudo apt-get update before it, because the runner image's lists can be older than the mirror and their stale versions 404.`,
    )
  }
})

test('the changes step is named for the commit it tests, in the form ci-tested.sh reads back', () => {
  const why = "tests.yml's changes step and scripts/ci-tested.sh no longer agree on the name 'Pipeline for <sha>'. The script reads the commit an earlier run tested from that name, so rename both together."
  const steps = workflowJobs().find(j => j.name === 'changes')?.steps ?? []
  const name = steps.map(s => s.match(/^ *name: (.+)$/m)?.[1] ?? '').find(n => n.startsWith('Pipeline for')) ?? ''
  const shaOf = /\$\{\{ github\.sha \}\}/
  assert.match(name, /^Pipeline for \$\{\{ github\.sha \}\}$/, why)
  const capture = readFileSync(join(REPO, 'scripts/ci-tested.sh'), 'utf8').match(/capture\("(.+?)"\)/)?.[1] ?? ''
  assert.notEqual(capture, '', why)
  const sha = 'a'.repeat(40)
  assert.equal(new RegExp(capture).exec(name.replace(shaOf, sha))?.groups?.sha, sha, why)
})

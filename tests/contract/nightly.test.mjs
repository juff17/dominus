import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { parse } from 'yaml'

import { REPO } from '../harness.mjs'
import { repeatsIn, resultOf } from '../nightly/result.mjs'
import { newestFull, nights, settle, suitesResult, summary } from '../nightly/summary.mjs'
import { NIGHTLY, commandOf, pick } from '../nightly/tests.mjs'

const root = mkdtempSync(join(tmpdir(), 'nightly-'))
after(() => rmSync(root, { recursive: true, force: true }))

const COMMIT = 'a'.repeat(40)
const OTHER = 'b'.repeat(40)
const NOW = Date.parse('2026-12-28T18:00:00Z')
const flow = parse(readFileSync(join(REPO, '.github/workflows/nightly.yml'), 'utf8'))
const sh = (script, o = {}) => resultOf(['bash', '-c', script], { test: 'one', commit: COMMIT, ms: 20_000, cwd: root, ...o })
const passed = name => ({ test: name, commit: COMMIT, outcome: /** @type {const} */ ('passed'), seconds: 61, repeat: [], said: '' })
const run = (id, created_at, more = {}) => ({ id, created_at, status: 'completed', conclusion: 'success', event: 'schedule', html_url: `https://run/${id}`, head_sha: COMMIT, ...more })

test('each entry has a name of its own, a command that exists and a limit GitHub allows', () => {
  const { scripts } = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8'))
  assert.equal(new Set(NIGHTLY.map(t => t.name)).size, NIGHTLY.length)
  for (const t of NIGHTLY) {
    assert.match(t.name, /^[a-z][a-z-]+$/)
    assert.ok(t.minutes > 0 && t.minutes <= 340, `${t.name}: a GitHub job ends after 360 minutes, and needs 20 of them to set up and report`)
    assert.ok(t.run[0] === 'npm' ? scripts[t.run[2]] : existsSync(join(REPO, t.run[0])), t.run.join(' '))
  }
})

test('the workflow runs what the list holds, every night and by hand, and reports whatever happened', () => {
  assert.deepEqual(Object.keys(flow.on).sort(), ['schedule', 'workflow_dispatch'])
  assert.equal(flow.jobs.run.strategy.matrix.test, '${{ fromJSON(needs.list.outputs.tests) }}')
  assert.equal(flow.jobs.run.strategy['fail-fast'], false)
  assert.equal(flow.jobs.report.if, 'always()')
  assert.deepEqual(flow.jobs.report.needs, ['list', 'run'])
  assert.equal(flow.jobs.run.steps.find(s => s.uses?.startsWith('actions/upload-artifact@')).if, 'always()')
  const listed = spawnSync(process.execPath, ['tests/nightly/run.mjs', '--list', 'chaos property'], { cwd: REPO, encoding: 'utf8' })
  assert.deepEqual(JSON.parse(listed.stdout).map(t => t.name), ['property', 'chaos'])
  assert.throws(() => pick('chaos nope'), /No nightly test is called nope/)
})

test('a seed and a number of cases reach the command, and a number that isn’t one is refused', () => {
  const [forge, chaos] = [...pick('fuzz-forge'), ...pick('chaos')]
  assert.equal(commandOf(forge, { seed: 7 }).join(' '), 'npm run fuzz -- forge --seed=7 --seconds=600')
  assert.equal(commandOf(forge, { seed: 7, cases: '100' }).join(' '), 'npm run fuzz -- forge --seed=7 --cases=100')
  assert.equal(commandOf(chaos, { seed: 7, cases: '100' }).join(' '), 'npm run chaos')
  assert.throws(() => commandOf(forge, { seed: 7, cases: '1; id' }), /not a number of cases/)
})

test('a test that passes says so, and one that fails keeps its last words and how to repeat it', async () => {
  const ok = await sh('echo fine')
  assert.deepEqual({ ...ok, seconds: 0 }, { test: 'one', commit: COMMIT, outcome: 'passed', seconds: 0, repeat: [], said: '' })
  const bad = await sh('echo "To see this again: npm run fuzz -- forge --seed=1 --at=2"; echo broke >&2; exit 3')
  assert.equal(bad.outcome, 'failed')
  assert.deepEqual(bad.repeat, ['npm run fuzz -- forge --seed=1 --at=2'])
  assert.match(bad.said, /broke\nEnded with 3\.$/)
  assert.deepEqual(repeatsIn('nothing of use', 'npm run chaos'), ['npm run chaos'])
  const none = await resultOf([join(root, 'missing')], { test: 'one', commit: COMMIT, ms: 1000, cwd: root })
  assert.equal(none.outcome, 'failed')
  assert.match(none.said, /ENOENT/)
})

test('a test that hangs is stopped with all it started, and shows as timed out even when it then exits with 0', async () => {
  const hung = await sh('trap "" TERM; (trap "" TERM; sleep 300) & echo $! >child; wait; sleep 300', { ms: 500, graceMs: 300 })
  assert.equal(hung.outcome, 'timed out')
  const child = Number(readFileSync(join(root, 'child'), 'utf8'))
  const state = spawnSync('ps', ['-o', 'stat=', '-p', String(child)], { encoding: 'utf8' }).stdout.trim()
  assert.ok(state === '' || state.startsWith('Z'), `still there: ${state}`)
  assert.equal((await sh('trap "exit 0" TERM; sleep 300 & wait', { ms: 500 })).outcome, 'timed out')
  const stop = new AbortController()
  const stopped = await sh('trap "exit 0" TERM; echo ready; sleep 300 & wait', { stop: stop.signal, show: text => text.includes('ready') && stop.abort() })
  assert.equal(stopped.outcome, 'failed')
  assert.match(stopped.said, /Stopped from outside/)
})

test('a test with no result, or one from another commit, did not run', () => {
  const settled = settle(['a', 'b', 'c'], [passed('a'), { ...passed('b'), commit: OTHER }], COMMIT, [])
  assert.deepEqual(settled.map(r => r.outcome), ['passed', 'did not run', 'did not run'])
  assert.deepEqual(settled[2].repeat, ['npm run nightly -- c'])
})

test('a pass left by an earlier attempt does not count when the job then broke', () => {
  const jobs = [{ name: 'a', conclusion: 'failure' }, { name: 'b', conclusion: 'success' }]
  const settled = settle(['a', 'b'], [passed('a'), passed('b')], COMMIT, jobs)
  assert.deepEqual(settled.map(r => r.outcome), ['did not run', 'passed'])
  assert.match(settled[0].said, /earlier attempt/)
})

test('the tests workflow counts through its newest full run of the last 12 hours', () => {
  const runs = [run(1, '2026-12-26T06:00:00Z'), run(2, '2026-12-28T06:30:00Z'), run(3, '2026-12-28T07:00:00Z', { event: 'push', conclusion: 'failure' })]
  assert.equal(newestFull(runs, NOW)?.id, 2)
  const going = run(4, '2026-12-28T17:50:00Z', { event: 'workflow_dispatch', status: 'in_progress', conclusion: null })
  assert.equal(newestFull([...runs, going], NOW)?.id, 2)
  assert.equal(newestFull([going], NOW)?.id, 4)
  assert.equal(suitesResult(newestFull([runs[0], runs[2]], NOW), COMMIT).outcome, 'did not run')
  assert.equal(suitesResult(runs[1], COMMIT).outcome, 'passed')
  assert.equal(suitesResult(run(4, '', { status: 'in_progress', conclusion: null }), COMMIT).outcome, 'timed out')
  for (const conclusion of ['failure', 'cancelled', 'startup_failure']) assert.equal(suitesResult(run(4, '', { conclusion }), COMMIT).outcome, 'failed')
})

test('a night with no run shows as one that did not run, from the first night on', () => {
  const runs = [run(5, '2026-12-25T13:00:00Z'), run(6, '2026-12-27T13:00:00Z', { conclusion: 'timed_out' }), run(7, '2026-12-28T13:00:00Z', { status: 'in_progress', conclusion: null }), run(8, '2026-12-26T13:00:00Z', { event: 'workflow_dispatch' })]
  assert.deepEqual(nights(runs, NOW, { days: 14, own: 7 }).map(n => [n.day, n.outcome]), [['2026-12-28', 'this run'], ['2026-12-27', 'timed out'], ['2026-12-26', 'did not run'], ['2026-12-25', 'passed']])
  assert.deepEqual(nights([], NOW, { days: 14, own: 7 }), [])
})

test('the page counts what did not pass, and output can’t break out of its block', () => {
  const text = summary([passed('a'), { ...passed('b'), outcome: 'failed', repeat: ['npm run b'], said: 'x\n````\n<img src=y>' }], COMMIT, [])
  assert.match(text, /## 1 of 2 did not pass/)
  assert.match(text, /\| a \| ✅ passed \| 1 min \| `a{12}` \|/)
  assert.match(text, /\n`{5}text\nx\n````\n<img src=y>\n`{5}\n/)
  assert.match(summary([passed('a')], COMMIT, []), /## All 1 passed/)
})

/** @param {string} name @param {string} gh */
function reportWith(name, gh) {
  const box = join(root, name)
  mkdirSync(join(box, 'bin'), { recursive: true })
  writeFileSync(join(box, 'bin', 'gh'), `#!/bin/sh\n${gh}\n`, { mode: 0o755 })
  const env = { PATH: `${join(box, 'bin')}:${process.env.PATH}`, REPO: 'acme/web', COMMIT, GITHUB_RUN_ID: '9', GITHUB_STEP_SUMMARY: join(box, 'page') }
  return {
    box,
    /** @param {string} tests */
    report: tests => spawnSync(process.execPath, [join(REPO, 'tests/nightly/report.mjs'), join(box, 'results')], { cwd: box, env: { ...env, TESTS: tests }, encoding: 'utf8' }),
  }
}
const JOBS = '{"jobs":[],"workflow_runs":[]}'

test('the report fails on a missing or broken result, and passes only when every test did', () => {
  const { box, report } = reportWith('report', `echo '${JOBS}'`)
  mkdirSync(join(box, 'results', 'nightly-chaos'), { recursive: true })
  const file = join(box, 'results', 'nightly-chaos', 'chaos.json')
  for (const broken of ['{"test":"chaos"}', '{"test":']) {
    writeFileSync(file, broken)
    const r = report('chaos')
    assert.equal(r.status, 1)
    assert.match(r.stdout, /\| chaos \| ⚠️ did not run/)
    assert.match(r.stdout, /chaos\.json could not be read/)
  }
  writeFileSync(file, JSON.stringify(passed('chaos')))
  const ok = report('chaos')
  assert.equal(ok.status, 0, ok.stderr)
  assert.match(readFileSync(join(box, 'page'), 'utf8'), /All 1 passed/)
  assert.deepEqual(JSON.parse(readFileSync(join(box, 'nightly.json'), 'utf8')), { commit: COMMIT, results: [passed('chaos')] })
  const missing = report('chaos property')
  assert.equal(missing.status, 1)
  assert.match(missing.stdout, /\| property \| ⚠️ did not run/)
  const all = report('')
  assert.equal(all.status, 1)
  assert.match(all.stdout, /tests\.yml \| ⚠️ did not run/)
})

test('when GitHub does not answer, the page still shows the results, says so, and is not green', () => {
  const { box, report } = reportWith('offline', 'echo "HTTP 502" >&2; exit 1')
  const none = report('chaos')
  assert.equal(none.status, 1)
  assert.match(none.stdout, /The results could not be downloaded/)
  mkdirSync(join(box, 'results'))
  writeFileSync(join(box, 'results', 'chaos.json'), JSON.stringify(passed('chaos')))
  const r = report('chaos')
  assert.equal(r.status, 1)
  assert.match(r.stdout, /\| chaos \| ✅ passed/)
  assert.match(r.stdout, /This run's jobs could not be read from GitHub/)
})

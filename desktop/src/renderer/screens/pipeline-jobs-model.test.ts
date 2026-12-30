import assert from 'node:assert/strict'
import { test } from 'node:test'
import { type Job, firstOf, groupsOf, isInList, mustAsk, noLogText, numberOf, questionOf, refOf, repoOf, span, timeOf, wordOf } from './pipeline-jobs-model.ts'
import { TEAM_PROJECT } from '../../../../tests/fixtures/names.ts'

const job = (name: string, more: Partial<Job> = {}): Job => ({ id: name, name, stage: 'test', state: 'success', isOptional: false, env: '', startedAt: 0, seconds: 0, url: '', gateKey: '', isProduction: false, steps: [], can: null, scheduled: null, ...more })

test('a pipeline is told apart by its repo, PR or branch, workflow and number', () => {
  assert.deepEqual([repoOf({ project: TEAM_PROJECT }), refOf({ ref: 'refs/merge-requests/12/head', prRef: '!12' }), refOf({ ref: 'main', prRef: '' })], ['api', '!12', 'main'])
  assert.deepEqual([numberOf({ name: 'CI', number: 31 }), numberOf({ name: '', number: 4512 }), numberOf({})], ['CI #31', '#4512', ''])
})

test('jobs group by stage in order, and all in one group on GitHub', () => {
  const groups = groupsOf([job('a', { stage: 'build' }), job('b', { state: 'failed' }), job('c')])
  assert.deepEqual(groups.map(g => [g.name, g.jobs.length, g.passed]), [['build', 1, 1], ['test', 2, 1]])
  assert.deepEqual(groupsOf([job('a', { stage: '' })]).map(g => g.name), ['Jobs'])
})

test('the job that needs you opens first', () => {
  const all = [job('ok'), job('flaky', { state: 'failed', isOptional: true }), job('deploy', { state: 'manual' }), job('e2e', { state: 'failed' })]
  assert.equal(firstOf(all)?.name, 'e2e')
  assert.equal(firstOf(all.slice(0, 3))?.name, 'deploy')
  assert.equal(firstOf(all.slice(0, 2))?.name, 'flaky')
  assert.equal(firstOf([job('a'), job('b')])?.name, 'a')
  assert.equal(firstOf([]), undefined)
})

test('only what needs you has a button in the list, and production asks first', () => {
  assert.deepEqual((['run', 'retry', 'later', 'again', 'cancel', null] as const).map(can => isInList(job('a', { can }))), [true, true, true, false, false, false])
  assert.equal(isInList(job('a', { scheduled: 'p1' })), true)
  const prod = (can: Job['can']) => mustAsk(job('a', { isProduction: true, can }))
  assert.deepEqual([prod('run'), prod('again'), prod('cancel'), prod(null), mustAsk(job('a', { can: 'run' }))], [true, true, false, false, false])
})

test('words and times', () => {
  assert.deepEqual([wordOf(job('a')), wordOf(job('a', { state: 'manual' })), wordOf(job('a', { state: 'failed', scheduled: 'p1' }))], ['passed', 'waits for you', 'retries when the run ends'])
  assert.deepEqual([span(9.6), span(64), span(3660)], ['10s', '1m 04s', '1h 01m'])
  assert.deepEqual([timeOf(job('a', { state: 'running', startedAt: 1000 }), 63_000), timeOf(job('a', { seconds: 41 }), 0), timeOf(job('a', { startedAt: 1000, seconds: 41 }), 90_000), timeOf(job('a'), 0)], ['1m 02s', '41s', '41s', ''])
  assert.match(noLogText(job('a', { state: 'running' }), 'gh'), /once the job ends/)
  assert.match(noLogText(job('a', { state: 'running' }), 'gl'), /first line/)
})

test('a question about production is dropped once the job it asked about can do something else', () => {
  const deploy = (can: Job['can']) => job('deploy', { id: '9', isProduction: true, can })
  const asked = questionOf(deploy('run'))
  assert.notEqual(asked, '')
  assert.equal(questionOf(deploy('run')), asked)
  for (const can of ['cancel', 'again', 'retry', null] as const) assert.notEqual(questionOf(deploy(can)), asked, `${can}: someone else started it`)
  assert.equal(questionOf(deploy('cancel')), '')
})

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { noTally } from '../../../../backend/services/monitors/tally.ts'
import type { Pipeline } from './monitors.tsx'
import { actOf, callsOf, isLive, pipesAt, pipesOfPr, saidOf } from './pipe-act-model.ts'
import { APP_PROJECT, pullUrl } from '../../../../tests/fixtures/names.ts'

const t = (o: object) => ({ ...noTally(), ...o })
const broken = (id: string, more: object = {}) => ({ id, name: id, stage: '', isProduction: false, scheduled: null, ...more })
const pipe = (key: string, more: Partial<Pipeline> = {}): Pipeline => ({ key, forge: 'gh', project: APP_PROJECT, url: '', ref: 'main', state: 'failed', stages: [], gates: [], broken: [], from: ['mine'], ...more })
const calls = (tally: object, ...pipes: Pipeline[]) => {
  const act = actOf(t(tally), pipes)
  return act && callsOf(act)
}

test('Retry sends the failed job, or all of them at once when the run has ended', () => {
  assert.deepEqual(calls({ failed: 1 }, pipe('gh:1', { broken: [broken('7')] })), ['/v1/pipelines/gh%3A1/jobs/7/retry'])
  const two = { broken: [broken('7'), broken('8')] }
  assert.deepEqual(calls({ failed: 2 }, pipe('p', two)), ['/v1/pipelines/p/retry'])
  assert.deepEqual(calls({ failed: 2 }, pipe('p', { ...two, state: 'running' })), ['/v1/pipelines/p/jobs/7/retry', '/v1/pipelines/p/jobs/8/retry'])
  assert.deepEqual(calls({ failed: 2 }, pipe('p', { broken: [broken('7'), broken('8', { isProduction: true })] }))?.length, 2)
  assert.deepEqual(calls({ failed: 2 }, pipe('p', { broken: [broken('7')] }), pipe('q', { broken: [broken('9')] })), ['/v1/pipelines/p/jobs/7/retry', '/v1/pipelines/q/jobs/9/retry'])
})

test('a retry that waits for the run says so and can be undone', () => {
  const held = pipe('p', { state: 'running', broken: [broken('7', { scheduled: '1-retry' })] })
  assert.deepEqual(calls({ failed: 1, job: 'unit' }, held), ['/v1/proposals/1-retry/reject'])
  assert.equal(saidOf(t({ failed: 1, job: 'unit' }), [held]).text, 'unit retries when the run ends')
})

test('Run starts the first gate that isn’t skipped, and says when it is for production', () => {
  const gates = [{ key: 'a', id: '1', kind: 'job', name: 'eu', isSkipped: true }, { key: 'b', id: '2', kind: 'job', name: 'prod', isProduction: true }]
  const act = actOf(t({ manual: 1 }), [pipe('p', { state: 'manual', gates })])
  assert.ok(act?.kind === 'run' && act.isProduction)
  assert.deepEqual(callsOf(act), ['/v1/pipelines/p/gates/b/run'])
  assert.equal(saidOf(t({ manual: 1, job: 'x' }), [pipe('p', { gates })]).text, 'prod waits for you')
})

test('nothing to press when it passes, runs, or its pipeline isn’t listed', () => {
  assert.deepEqual([calls({ passed: 2 }, pipe('p', { broken: [broken('7')] })), calls({ running: 1 }, pipe('p')), calls({ failed: 1 })], [null, null, null])
})

test('pipelines are found by PR and by commit, and a held GitHub run is still live', () => {
  const all = [pipe('p', { pr: pullUrl(1, APP_PROJECT), sha: 'abcdef1234' }), pipe('q')]
  assert.deepEqual([pipesOfPr(all, 'https://github.com/JD/app/pull/1').length, pipesAt(all, 'abcdef12').length, pipesAt(all, '').length], [1, 1, 0])
  assert.deepEqual([isLive({ state: 'manual', forge: 'gh' }), isLive({ state: 'manual', forge: 'gl' }), isLive({ state: 'failed', forge: 'gh' })], [true, false, false])
})

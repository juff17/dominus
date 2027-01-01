import assert from 'node:assert/strict'
import { test } from 'node:test'
import { noTally } from '../../../../backend/clients/forge/tally.ts'
import type { Pipeline } from '../../../../backend/services/monitors/api.ts'
import { actOf, callsOf, isLive, pipesAt, pipesOfPr, saidOf } from './pipe-act-model.ts'
import { APP_PROJECT, pullUrl } from '../../../../tests/fixtures/names.ts'

const gates: Pipeline['gates'] = [{ key: 'a', id: '1', kind: 'job', name: 'eu', isSkipped: true }, { key: 'b', id: '2', kind: 'job', name: 'prod', isProduction: true }]
const t = (o: object) => ({ ...noTally(), ...o })
const broken = (id: string, more: object = {}) => ({ id, name: id, stage: '', isProduction: false, scheduled: null, ...more })
const pipe = (key: string, more: Partial<Pipeline> = {}): Pipeline => ({ key, forge: 'gh', host: 'github.com', id: 1, name: '', number: 1, project: APP_PROJECT, url: '', ref: 'main', state: 'failed', stages: [], gates: [], broken: [], from: ['mine'], ...more })
const on = (pipelineKey: string, body: object) => ({ pipelineKey, body })
const calls = (tally: object, ...pipes: Pipeline[]) => {
  const act = actOf(t(tally), pipes)
  return act && callsOf(act)
}

test('Retry sends the failed job, or all of them at once when the run has ended', () => {
  assert.deepEqual(calls({ failed: 1 }, pipe('gh:1', { broken: [broken('7')] })), [on('gh:1', { action: 'retry', jobId: '7' })])
  const two = { broken: [broken('7'), broken('8')] }
  assert.deepEqual(calls({ failed: 2 }, pipe('p', two)), [on('p', { action: 'retry' })])
  assert.deepEqual(calls({ failed: 2 }, pipe('p', { ...two, state: 'running' })), [on('p', { action: 'retry', jobId: '7' }), on('p', { action: 'retry', jobId: '8' })])
  assert.deepEqual(calls({ failed: 2 }, pipe('p', { broken: [broken('7'), broken('8', { isProduction: true })] }))?.length, 2)
  assert.deepEqual(calls({ failed: 2 }, pipe('p', { broken: [broken('7')] }), pipe('q', { broken: [broken('9')] })), [on('p', { action: 'retry', jobId: '7' }), on('q', { action: 'retry', jobId: '9' })])
})

test('a retry that waits for the run says so and can be undone', () => {
  const held = pipe('p', { state: 'running', broken: [broken('7', { scheduled: '1-retry' })] })
  assert.deepEqual(calls({ failed: 1, job: 'unit' }, held), [{ proposalId: '1-retry' }])
  assert.equal(saidOf(t({ failed: 1, job: 'unit' }), [held]).text, 'unit retries when the run ends')
})

test('Run starts the first gate that isn’t skipped, and says when it is for production', () => {
  const act = actOf(t({ manual: 1 }), [pipe('p', { state: 'manual', gates })])
  assert.ok(act?.kind === 'run' && act.isProduction)
  assert.deepEqual(callsOf(act), [on('p', { action: 'run', gateKey: 'b' })])
  assert.equal(saidOf(t({ manual: 1, job: 'x' }), [pipe('p', { gates })]).text, 'prod waits for you')
})

test('nothing to press when it passes, runs, or its pipeline isn’t listed', () => {
  assert.deepEqual([calls({ passed: 2 }, pipe('p', { broken: [broken('7')] })), calls({ running: 1 }, pipe('p')), calls({ failed: 1 })], [null, null, null])
})

test('pipelines are found by PR and by commit, and a held GitHub run is still live', () => {
  const all = [pipe('p', { pr: pullUrl(1, APP_PROJECT), sha: 'abcdef1234' }), pipe('q')]
  assert.deepEqual([pipesOfPr(all, { url: 'https://github.com/JD/app/pull/1', headSha: 'abcdef1234' }).length, pipesAt(all, 'abcdef12').length, pipesAt(all, '').length], [1, 1, 0])
  assert.deepEqual([isLive({ state: 'manual', forge: 'gh' }), isLive({ state: 'manual', forge: 'gl' }), isLive({ state: 'failed', forge: 'gh' })], [true, false, false])
})

test('a PR’s row acts on the pipeline of its newest commit only, and says which PR it came from', () => {
  const url = pullUrl(1, APP_PROJECT)
  const old = pipe('old', { id: 1, pr: url, sha: 'aaa', broken: [broken('7')], gates: [gates[1]] })
  const mine = (pr: object, ...pipes: Pipeline[]) => pipesOfPr(pipes, { url, ...pr }).map(p => p.key)
  assert.deepEqual(mine({ headSha: 'bbb' }, old), [])
  assert.deepEqual(mine({}, old), [])
  assert.deepEqual(mine({ headSha: 'bbb' }, old, pipe('new', { id: 2, pr: url, sha: 'bbb' })), ['new'])
  assert.deepEqual(mine({ headSha: 'bbb', headPipelineId: 3 }, old, pipe('merged result', { id: 3, pr: url, sha: 'ccc' })), ['merged result'])
  const retry = actOf(t({ failed: 1 }), [old])
  const run = actOf(t({ manual: 1 }), [old])
  assert.deepEqual([retry, run].map(act => act && callsOf(act, url)), [[on('old', { action: 'retry', jobId: '7', prUrl: url })], [on('old', { action: 'run', gateKey: 'b', prUrl: url })]])
})

import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'

import { CONF } from '../harness.mjs'

const { gitlabJobState, githubJobState, stageOf } = await import('../../backend/clients/forge/pipelines.ts')
const { GitHub, stages } = await import(join(CONF, 'services/monitors/watchers/forge.ts'))

/** @type {[string, string | null, string][]} */
const GITHUB = [
  ['queued', null, 'pending'],
  ['requested', null, 'pending'],
  ['pending', null, 'pending'],
  ['waiting', null, 'manual'],
  ['in_progress', null, 'running'],
  ['completed', 'success', 'success'],
  ['completed', 'neutral', 'success'],
  ['completed', 'skipped', 'skipped'],
  ['completed', 'cancelled', 'canceled'],
  ['completed', 'stale', 'canceled'],
  ['completed', 'action_required', 'manual'],
  ['completed', 'failure', 'failed'],
  ['completed', 'timed_out', 'failed'],
  ['completed', 'startup_failure', 'failed'],
  ['completed', null, 'failed'],
  ['completed', 'something_new', 'failed'],
]
/** @type {[string, [string, boolean][]][]} */
const STAGES = [
  ['all-passed', [['success', false], ['success', false]]],
  ['one-failed', [['success', false], ['failed', false]]],
  ['optional-failed', [['success', false], ['failed', true]]],
  ['only-optional-failed', [['failed', true]]],
  ['running', [['success', false], ['running', false]]],
  ['queued', [['pending', false], ['created', false]]],
  ['manual', [['success', false], ['manual', false]]],
  ['not-started', [['created', false], ['scheduled', false]]],
  ['canceled', [['success', false], ['canceled', false]]],
  ['canceled-and-skipped', [['canceled', false], ['skipped', false]]],
  ['failed-beats-running', [['failed', false], ['running', false]]],
  ['optional-still-running', [['success', false], ['running', true]]],
]

test('the watchers and Monitors give each GitHub job the same state', () => {
  for (const [status, conclusion, want] of GITHUB) {
    assert.equal(GitHub.checkStatus({ status, conclusion }), want, `the watcher, ${status} ${conclusion}`)
    assert.equal(githubJobState(status, conclusion ?? ''), want, `Monitors, ${status} ${conclusion}`)
  }
})

test('the watchers and Monitors give each GitLab stage the same state', () => {
  const watcher = name => {
    const jobs = STAGES.find(([n]) => n === name)?.[1] ?? []
    const checks = jobs.map(([s, o], i) => ({ id: i, name: `j${i}`, group: name, job: `j${i}`, status: gitlabJobState(s), url: '', waited: 0, allow_failure: o }))
    return stages(checks)[0]?.status ?? null
  }
  for (const [name, jobs] of STAGES) {
    const alt = stageOf(jobs.map(([s, o]) => ({ state: gitlabJobState(s), optional: o })))
    assert.equal(watcher(name), alt === 'skipped' ? null : alt, name)
  }
  /** @type {[string, boolean][]} */
  const skipped = [['skipped', false], ['skipped', false]]
  assert.equal(stages(skipped.map(([s, o], i) => ({ id: i, name: 'j', group: 'all-skipped', job: 'j', status: gitlabJobState(s), url: '', waited: 0, allow_failure: o }))).length, 0)
  assert.equal(stageOf(skipped.map(([s, o]) => ({ state: gitlabJobState(s), optional: o }))), 'skipped')
})

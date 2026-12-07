// Contract between the watchers (services/watchers/, pipeline-watch and
// pr-babysit) and Monitors' Pipelines view (services/monitors/pipelines.ts):
// the same jobs get the same job and stage states on both sides. The job
// states are one function both call; a stage's state the watchers roll up
// themselves (forge.ts stages()), which must agree with Monitors' stageOf.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'

import { CONF } from '../harness.mjs'

const { gitlabJobState, githubJobState, stageOf } = await import(join(CONF, 'services/monitors/pipelines.ts'))
const { GitHub, stages } = await import(join(CONF, 'services/watchers/forge.ts'))

const GITHUB = [
  ['queued', null],
  ['requested', null],
  ['pending', null],
  ['waiting', null],
  ['in_progress', null],
  ...['success', 'neutral', 'skipped', 'cancelled', 'stale', 'action_required', 'failure', 'timed_out', 'startup_failure', null, 'something_new'].map(c => ['completed', c]),
]
// [stage, [[status, allow_failure]…]]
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
  assert.deepEqual(
    GITHUB.map(([status, conclusion]) => GitHub.checkStatus({ status, conclusion })),
    GITHUB.map(([s, c]) => githubJobState(s, c ?? '')),
  )
})

// Monitors calls a stage's state passed; the watchers' rollup says it the
// same, and leaves out a stage whose jobs were all skipped, which Monitors
// draws skipped.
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
  const skipped = [['skipped', false], ['skipped', false]]
  assert.equal(stages(skipped.map(([s, o], i) => ({ id: i, name: 'j', group: 'all-skipped', job: 'j', status: gitlabJobState(s), url: '', waited: 0, allow_failure: o }))).length, 0)
  assert.equal(stageOf(skipped.map(([s, o]) => ({ state: gitlabJobState(s), optional: o }))), 'skipped')
})

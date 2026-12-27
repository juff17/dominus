import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'

import { CONF } from '../harness.mjs'

const { gitlabJobState, githubJobState, stageOf } = await import('../../backend/services/monitors/pipelines.ts')
const { GitHub, stages } = await import(join(CONF, 'services/watchers/forge.ts'))

/** @type {[string, string | null][]} */
const GITHUB = [
  ['queued', null],
  ['requested', null],
  ['pending', null],
  ['waiting', null],
  ['in_progress', null],
  ...['success', 'neutral', 'skipped', 'cancelled', 'stale', 'action_required', 'failure', 'timed_out', 'startup_failure', null, 'something_new'].map(c => /** @type {[string, string | null]} */ (['completed', c])),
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
  assert.deepEqual(
    GITHUB.map(([status, conclusion]) => GitHub.checkStatus({ status, conclusion })),
    GITHUB.map(([s, c]) => githubJobState(s, c ?? '')),
  )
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

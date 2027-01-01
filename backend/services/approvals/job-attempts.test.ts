import assert from 'node:assert/strict'
import { test } from 'node:test'

import { clock, execWith, fakeForge } from '../../../tests/fixtures/proposals/fake-forge.ts'
import { PROJECT, pullUrl } from '../../../tests/fixtures/names.ts'
import { job } from './job.ts'
import { type Fetch, OnlyUserError, OutdatedError, type Stored } from './types.ts'

const SHA = 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0'
const PULL = `repos/${PROJECT}/pulls/91`
const ACTIONS = `repos/${PROJECT}/actions`
const RUN = `${ACTIONS}/runs/5`
const LATEST = `${RUN}/jobs?filter=latest&per_page=100&page=1`

const latest = (...jobs: [number, string, string][]) => ({ [LATEST]: { jobs: jobs.map(([id, name, conclusion]) => ({ id, name, conclusion })) } })

const noFetch: Fetch = async () => {
  throw new Error('nothing here fetches')
}

async function retryOf77(routes: Record<string, unknown>) {
  const forge = fakeForge({
    [PULL]: { head: { sha: SHA } },
    [RUN]: { id: 5, status: 'completed', run_attempt: 2 },
    [`${ACTIONS}/jobs/77`]: { name: 'unit', head_sha: SHA, run_id: 5 },
    ...routes,
  })
  const cx = { exec: execWith(forge), fetch: noFetch, env: {} }
  const built = await job.build({ kind: 'retry', prUrl: pullUrl(91), job: { id: '77', name: 'unit' } }, { session: 's1', pane: '%7', tmux: '' }, { ...cx, history: () => [] })
  const stored = { ...built, id: 'p1', status: 'pending', at: 1, session: 's1' } as Stored
  forge.reset()
  return { forge, approve: () => job.run(stored, { ...cx, clock: clock() }) }
}

test('a retry of a job from an older attempt reruns the job of that name in the latest attempt', async () => {
  const r = await retryOf77(latest([88, 'unit (26)', 'failure'], [87, 'unit', 'failure'], [86, 'lint', 'success']))
  assert.deepEqual(await r.approve(), { message: 'Retried unit' })
  assert.deepEqual(r.forge.paths(), [
    ['gh', 'GET', PULL],
    ['gh', 'GET', RUN],
    ['gh', 'GET', LATEST],
    ['gh', 'POST', `${ACTIONS}/jobs/87/rerun`],
  ])
})

test('a retry keeps its job when that one is from the latest attempt, even beside another of its name', async () => {
  const r = await retryOf77(latest([87, 'unit', 'failure'], [77, 'unit', 'failure']))
  assert.deepEqual(await r.approve(), { message: 'Retried unit' })
  assert.deepEqual(r.forge.posts().map(c => c.path), [`${ACTIONS}/jobs/77/rerun`])
})

test('a retry runs nothing and is outdated once the latest attempt passed the job', async () => {
  const r = await retryOf77(latest([87, 'unit', 'success']))
  await assert.rejects(r.approve(), (e: unknown) => e instanceof OutdatedError && e.message === 'unit passed in a newer attempt of run 5; nothing was run')
  assert.deepEqual(r.forge.posts(), [])
})

test('a retry runs nothing when the latest attempt has no job of its name, or more than one', async () => {
  const r = await retryOf77(latest([86, 'lint', 'failure']))
  await assert.rejects(r.approve(), /^Error: The latest attempt of run 5 has no job named unit; retry it from the run’s own page$/)
  r.forge.serve(latest([87, 'unit', 'failure'], [88, 'unit', 'failure']))
  await assert.rejects(r.approve(), /^Error: The latest attempt of run 5 has 2 jobs named unit; retry it from the run’s own page$/)
  assert.deepEqual(r.forge.posts(), [])
})

test('a rerun, a workflow approval or a deployment that got no answer may be running already, and a refused one just failed', async () => {
  const jobs = [
    { kind: 'retry', sent: `${ACTIONS}/jobs/77/rerun`, job: { id: '77', name: 'unit', run_id: '5' } },
    { kind: 'deploy', sent: `${RUN}/approve`, job: { id: 'run:5', name: 'unit' } },
    { kind: 'deploy', sent: `${RUN}/pending_deployments`, job: { id: '77', name: 'unit', run_id: '5', environments: [{ id: 3, name: 'prod' }] } },
  ]
  for (const { kind, sent, job: given } of jobs) {
    const forge = fakeForge({ [RUN]: { id: 5, status: 'completed', run_attempt: 1 }, [`GET ${RUN}/pending_deployments`]: [{ environment: { id: 3 }, current_user_can_approve: true }] })
    const pr = { key: 'k', url: `https://github.com/${PROJECT}/actions/runs/5`, number: 5, forge: 'github', repo: 'gizmo', ref: 'run #5', isPipeline: true }
    const p: Stored = { id: 'p1', kind, status: 'pending', at: 1, title: '', key: `${kind}:77`, session: 's1', pr, job: given }
    const fails = async (stderr: string) => {
      forge.serve({ [`POST ${sent}`]: { _exit: 1, _stderr: stderr } })
      return job.run(p, { exec: execWith(forge), fetch: noFetch, env: {}, clock: clock() }).then(() => null, (e: unknown) => e as Error)
    }
    const lost = await fails('Post "https://api.github.com": unexpected EOF')
    assert.ok(lost instanceof OnlyUserError, sent)
    assert.match(lost.message, /unit may be running already/)
    const refused = await fails('HTTP 422: Unprocessable Entity')
    assert.ok(refused && !(refused instanceof OnlyUserError), sent)
    assert.equal(forge.posts().length, 2)
  }
})

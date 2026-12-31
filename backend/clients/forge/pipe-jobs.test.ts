import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

import { run } from '../../core/proc.ts'
import { type PipeJob, MOST_LINES, canOf, canRetryAll, isProduction, jobsClient, logLines } from './pipe-jobs.ts'
import { type Pipe, githubPipe, gitlabPipe } from './pipelines.ts'
import { retryJob } from '../../services/monitors/retry.ts'
import { GITLAB_HOST, PROJECT, pullUrl, TEAM_PROJECT } from '../../../tests/fixtures/names.ts'

const FIXTURES = join(import.meta.dirname, '../../../tests/fixtures/forge')
const json = (name: string): unknown => JSON.parse(readFileSync(join(FIXTURES, name), 'utf8').replace(/"@-\d+[mhd]"/g, '"2026-11-11T12:00:00.000Z"'))
const quiet = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} }
const client = jobsClient({ run: ([cli = '', ...args], opts) => run(['node', join(FIXTURES, 'fake-forge.mjs'), cli, ...args], opts), log: quiet })

const GL = gitlabPipe((json('glab/projects_platform%2Fapi_pipelines.json') as unknown[])[0], json('glab/projects_platform%2Fapi_pipelines_4512_jobs.json'), GITLAB_HOST, TEAM_PROJECT) as Pipe
const GH = githubPipe(json('gh/repos_jd_gizmo_actions_runs_601.json'), json('gh/repos_jd_gizmo_actions_runs_601_jobs.json'), json('gh/repos_jd_gizmo_actions_runs_601_pending_deployments.json'), 'github.com', PROJECT, { pr: pullUrl(77), prRef: '#77' }) as Pipe

const job = (more: Partial<PipeJob> = {}): PipeJob => ({ id: '1', name: 'test', stage: 'test', state: 'failed', isOptional: false, env: '', startedAt: 0, seconds: 0, url: '', gateKey: '', isProduction: false, steps: [], ...more })

test('a GitLab pipeline’s jobs by stage, a manual one with the gate that runs it', async () => {
  const { jobs, pipe, isLive } = await client.read(GL)
  assert.deepEqual([pipe.id, pipe.number, isLive], [4512, 4512, false])
  assert.deepEqual(jobs.map(j => [j.stage, j.name, j.state]), [
    ['build', 'build', 'success'],
    ['test', 'test', 'success'],
    ['scan', 'scan', 'success'],
    ['deploy', 'deploy:prod-1', 'manual'],
    ['deploy', 'deploy:prod-2', 'manual'],
    ['notify', 'notify', 'waiting'],
  ])
  const prod = jobs.find(j => j.name === 'deploy:prod-1')!
  assert.deepEqual([prod.gateKey, prod.isProduction, canOf('gl', prod, isLive)], ['gl:gitlab.example.com:platform/api:4512:job:9001', true, 'run'])
})

test('a retried GitLab job, with a newer id, keeps its stage’s place', () => {
  const jobs = [{ id: 1, name: 'a', stage: 'build', status: 'success' }, { id: 2, name: 'c', stage: 'deploy', status: 'manual' }, { id: 3, name: 'b', stage: 'test', status: 'running' }]
  const names = (order?: string[]) => gitlabPipe({ id: 9, status: 'running' }, jobs, 'h', 'p', { order })!.stages.map(s => s.name)
  assert.deepEqual(names(), ['build', 'deploy', 'test'])
  assert.deepEqual(names(['build', 'test', 'deploy', 'gone']), ['build', 'test', 'deploy'])
})

test('a GitHub run’s jobs, the one that waits matched with its environment', async () => {
  const { jobs, pipe, isLive } = await client.read(GH)
  assert.deepEqual([pipe.name, pipe.number, pipe.pr, isLive], ['deploy', 31, pullUrl(77), true])
  assert.deepEqual(jobs.map(j => [j.id, j.name, j.state, j.seconds, j.env, canOf('gh', j, isLive)]), [
    ['6011', 'build', 'success', 72, '', null],
    ['6012', 'test', 'success', 110, '', null],
    ['6013', 'deploy:staging', 'manual', 0, 'staging', 'run'],
  ])
  assert.deepEqual(jobs[0].steps, [{ name: 'Set up job', state: 'success' }])
})

test('what a job can do: GitHub holds a retry until its run ends and cancels no single job', () => {
  const can = (forge: 'gh' | 'gl', state: PipeJob['state'], isLive: boolean, more = {}) => canOf(forge, job({ state, ...more }), isLive)
  assert.deepEqual([can('gl', 'failed', true), can('gh', 'failed', true), can('gh', 'failed', false)], ['retry', 'later', 'retry'])
  assert.deepEqual([can('gl', 'success', true), can('gh', 'success', true), can('gh', 'success', false)], ['again', null, 'again'])
  assert.deepEqual([can('gl', 'running', true), can('gh', 'running', true)], ['cancel', null])
  assert.deepEqual([can('gl', 'manual', false), can('gl', 'manual', false, { gateKey: 'g' }), can('gl', 'waiting', true), can('gl', 'skipped', false)], [null, 'run', null, null])
})

test('Retry failed is for more than one blocking failure, once each can be retried, and never takes production along', () => {
  const two = [job(), job({ id: '2' }), job({ id: '3', state: 'success' })]
  assert.deepEqual([canRetryAll('gl', two, true), canRetryAll('gh', two, true), canRetryAll('gh', two, false)], [true, false, true])
  assert.equal(canRetryAll('gl', [job(), job({ isOptional: true })], false), false)
  assert.equal(canRetryAll('gl', [...two, job({ id: '4', state: 'canceled', isProduction: true })], false), false)
})

test('production is a word of its own in a job’s name, stage or environment', () => {
  assert.deepEqual(['deploy:prod-1', 'production', 'live', 'deploy_prod', 'Prod'].map(n => isProduction(n)), [true, true, true, true, true])
  assert.deepEqual(['product-tests', 'delivery', 'staging', 'reproduce', ''].map(n => isProduction(n)), [false, false, false, false, false])
})

test('a log loses its escapes, sections, stamps and overwritten progress, and its errors are marked', async () => {
  const { jobs } = await client.read(GL)
  assert.deepEqual(await client.log(GL, jobs.find(j => j.name === 'scan')!), { lines: [{ text: 'Preparing' }, { text: '$ npm test' }, { text: '100%' }, { text: 'ERROR: Job failed: exit code 1', isBad: true }], isCut: false })
  assert.deepEqual(await client.log(GH, job({ id: '6011' })), { lines: [{ text: 'Run npm ci' }, { text: 'added 412 packages' }, { text: 'Process completed with exit code 1.', isBad: true }], isCut: false })
  assert.deepEqual(logLines('0 failed\nno errors\nTypeError: x is undefined').lines.map(l => l.isBad ?? false), [false, false, true])
  const long = logLines(Array.from({ length: MOST_LINES + 5 }, (_, i) => `line ${i}`).join('\n'))
  assert.deepEqual([long.lines.length, long.lines[0].text, long.isCut], [MOST_LINES, 'line 5', true])
})

test('no log is asked for a job that has none yet, nor on GitHub while it runs', async () => {
  const asked: string[][] = []
  const c = jobsClient({ run: async args => (asked.push(args), { ok: true, out: 'x', err: '', exit: 0 }), log: quiet })
  for (const [pipe, state] of [[GL, 'manual'], [GL, 'waiting'], [GH, 'running']] as const) assert.deepEqual((await c.log(pipe, job({ state }))).lines, [])
  assert.equal(asked.length, 0)
  await c.log(GL, job({ state: 'running' }))
  assert.equal(asked.at(-1)?.at(-1), 'projects/platform%2Fapi/jobs/1/trace')
})

test('cancel and Retry failed go to each forge’s own address', async () => {
  const asked: string[] = []
  const c = jobsClient({ run: async args => (asked.push(args.slice(4).join(' ')), { ok: true, out: '', err: '', exit: 0 }), log: quiet })
  await c.cancel(GL, job())
  await c.cancel(GL)
  await c.cancel(GH)
  await c.retryAll(GL)
  await c.retryAll(GH)
  assert.deepEqual(asked, [
    '-X POST projects/platform%2Fapi/jobs/1/cancel',
    '-X POST projects/platform%2Fapi/pipelines/4512/cancel',
    '-X POST repos/jd/gizmo/actions/runs/601/cancel',
    '-X POST projects/platform%2Fapi/pipelines/4512/retry',
    '-X POST repos/jd/gizmo/actions/runs/601/rerun-failed-jobs',
  ])
})

test('a retry leaves nothing in Approvals unless it waits for the run to end', async () => {
  const dismissed: string[] = []
  const eng = (r: { ok: boolean; message: string; status: string }) =>
    ({
      propose: async () => ({ p: { id: 'p1' }, policy: 'ask', replaced: null, started: Promise.resolve({ id: 'p1', ...r }) }),
      dismiss: async (id: string) => (dismissed.push(id), { ok: true, message: '', id }),
    }) as unknown as Parameters<typeof retryJob>[0]
  assert.deepEqual(await retryJob(eng({ ok: true, message: 'Retried test', status: 'done' }), GL, job()), { isOk: true, tone: 'ok', message: 'Retried test' })
  assert.equal((await retryJob(eng({ ok: false, message: 'HTTP 403', status: 'failed' }), GL, job())).message, 'Couldn’t retry test: HTTP 403')
  assert.deepEqual(dismissed, ['p1', 'p1'])
  assert.equal((await retryJob(eng({ ok: true, message: 'Runs later', status: 'scheduled' }), GH, job())).message, 'test will be retried when the run ends')
  assert.equal(dismissed.length, 2)
})

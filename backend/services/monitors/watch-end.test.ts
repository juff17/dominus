import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CallFailed, Why } from '../../core/forge.ts'
import type { HostResult } from './forge.ts'
import { targetEnd } from './watch-end.ts'

const PR = 'https://github.com/u/app/pull/7'
const HOSTS = [
  { forge: 'gh', host: 'github.com', prs: [{ url: 'https://github.com/u/app/pull/8' }] },
  { forge: 'gl', host: 'gitlab.example.com', prs: [] },
] as unknown as HostResult[]

async function ask(target: string, answer: unknown) {
  const paths: string[] = []
  const end = await targetEnd({
    hosts: () => HOSTS,
    call: async (forge, host, path) => {
      paths.push(`${forge} ${host} ${path}`)
      if (answer instanceof Error) throw answer
      return answer
    },
  })(target)
  return [end, ...paths]
}

test('a PR is over once it merged or closed, and one still listed is not asked about', async () => {
  const path = 'gh github.com repos/u/app/pulls/7'
  assert.deepEqual(await ask(PR, { state: 'closed', merged: true }), ['fine', path])
  assert.deepEqual(await ask(PR, { state: 'closed' }), ['fine', path])
  assert.deepEqual(await ask(PR, { state: 'open' }), [null, path])
  assert.deepEqual(await ask('https://github.com/u/app/pull/8', {}), [null])
  assert.deepEqual(await ask('https://gitlab.example.com/g/r/-/merge_requests/3', { state: 'merged' }), ['fine', 'gl gitlab.example.com projects/g%2Fr/merge_requests/3'])
})

test('a pipeline is over once it finished, on GitHub and GitLab', async () => {
  const run = (status: string, conclusion = '') => ask('https://github.com/u/app/actions/runs/9', { status, conclusion })
  const path = 'gh github.com repos/u/app/actions/runs/9'
  const all = (xs: string[], one: (x: string) => Promise<unknown>) => Promise.all(xs.map(one))
  await all(['success', 'cancelled', 'skipped'], async c => assert.deepEqual(await run('completed', c), ['fine', path], c))
  assert.deepEqual(await run('completed', 'failure'), ['failed', path])
  await all(['in_progress', 'queued', 'waiting'], async s => assert.deepEqual(await run(s), [null, path], s))
  const pipe = (status: string) => ask('https://gitlab.example.com/g/r/-/pipelines/9', { status })
  const glPath = 'gl gitlab.example.com projects/g%2Fr/pipelines/9'
  assert.deepEqual(await pipe('success'), ['fine', glPath])
  assert.deepEqual(await pipe('failed'), ['failed', glPath])
  await all(['running', 'manual', 'created'], async s => assert.deepEqual(await pipe(s), [null, glPath], s))
})

test('a branch’s pipeline is its newest one', async () => {
  assert.deepEqual(await ask('github.com/u/app@feat/x', { workflow_runs: [{ status: 'completed', conclusion: 'success' }] }), ['fine', 'gh github.com repos/u/app/actions/runs?branch=feat%2Fx&per_page=1'])
  assert.deepEqual(await ask('gitlab.example.com/g/r@main', [{ status: 'running' }]), [null, 'gl gitlab.example.com projects/g%2Fr/pipelines?ref=main&per_page=1'])
  assert.deepEqual(await ask('github.com/u/app@main', { workflow_runs: [] }), [null, 'gh github.com repos/u/app/actions/runs?branch=main&per_page=1'])
  assert.deepEqual(await ask('nowhere.example.com/u/app@main', {}), [null])
})

test('one that is gone waits for the user, and a failed call is not an answer', async () => {
  const [gone] = await ask(PR, new CallFailed('gh: Not Found (HTTP 404)', Why.Failed, [], 1))
  assert.equal(gone, 'failed')
  await assert.rejects(ask(PR, new CallFailed('no network', Why.Failed, [], 1)), /no network/)
})

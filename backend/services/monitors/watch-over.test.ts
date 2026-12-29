import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import type { Agent } from '../../agents/classify.ts'
import type { Closable } from '../agents.ts'
import { ok } from '../result.ts'
import { IDLE_MS, KEEP_MS, closeOverWatches, watchEnd } from './watch-over.ts'

const root = mkdtempSync(join(tmpdir(), 'watch-over-'))
after(() => rmSync(root, { recursive: true, force: true }))

const PR = 'https://github.com/u/app/pull/7'
const RUN = 'https://github.com/u/app/actions/runs/9'
type Mon = Agent['monitors'][number]
const mon = (line: string, more: Partial<Mon> = {}): Mon =>
  ({ key: 'k', task: 't', description: 'd', kind: 'pr-babysit', command: '', state: 'ended', busy: false, event: { line, tag: /^\[(\w+)\]/.exec(line)?.[1] ?? '', at: 1 }, startedAt: 1, ended: { reason: 'stream ended', at: 1 }, history: [], ...more }) as Mon
const agent = (monitors: Mon[], more: Partial<Agent> = {}): Agent =>
  ({ id: 'a', title: 'a', jobId: 'j', pane: null, state: 'done', stateSince: 0, prompt: `/dominus:pr-babysit ${PR}`, monitors, ...more }) as unknown as Agent
const pipe = (line: string, more: Partial<Agent> = {}) => agent([mon(line)], { prompt: `/dominus:pr-babysit ${RUN}`, ...more })

let n = 0
function closer(agents: Agent[], more: { hasProposal?: () => boolean; closable?: () => Closable } = {}) {
  const closed: string[] = []
  const clock = { now: 0 }
  const w = {
    agents: () => agents,
    hasProposal: () => false,
    closable: () => 'yes' as Closable,
    close: async (a: Agent) => {
      closed.push(a.id)
      return ok('closed')
    },
    file: join(root, `${++n}.json`),
    now: () => clock.now,
    log: { info: () => {}, warn: () => {}, error: () => {} },
    ...more,
  }
  return { closed, clock, w, step: closeOverWatches(w) }
}

test('a watch is over once its PR ended or its pipeline finished, and only in a session started to watch', () => {
  for (const line of [`[merged] ${PR}`, `[closed] ${PR}`, '[done] the watch after the merge is over']) assert.equal(watchEnd(agent([mon(line)])), 'fine', line)
  for (const line of ['[pipeline] passed "ci" on main', '[pipeline] skipped "ci" on main', '[superseded] a newer push']) assert.equal(watchEnd(pipe(line)), 'fine', line)
  for (const line of ['[pipeline] failed "ci" on main', '[pipeline] canceled "ci" on main', '[stopped] test failed']) assert.equal(watchEnd(pipe(line)), 'failed', line)
  assert.equal(watchEnd(agent([mon('[pipeline] passed')])), null, 'a PR goes on after its pipeline')
  for (const tag of ['setup', 'auth', 'unwatched', 'push']) assert.equal(watchEnd(agent([mon(`[${tag}] x`)])), null, tag)
  assert.equal(watchEnd(agent([mon(`[merged] ${PR}`)], { prompt: 'Fix the login page' })), null)
  assert.equal(watchEnd(agent([mon(`[merged] ${PR}`), mon('[push] x', { state: 'watching', ended: null })])), null)
  assert.equal(watchEnd(agent([mon(`[merged] ${PR}`), mon('[setup] x', { startedAt: 2 })])), null, 'the newest watch decides')
  assert.equal(watchEnd(agent([])), null)
})

test('a monitor whose PR merged closes after five idle minutes, even once its ended watch left the list', async () => {
  const agents = [agent([mon(`[merged] ${PR}`)])]
  const c = closer(agents)
  await c.step()
  assert.deepEqual(c.closed, [])
  agents[0] = agent([])
  c.clock.now = IDLE_MS - 1
  await c.step()
  assert.deepEqual(c.closed, [])
  c.clock.now = IDLE_MS
  await c.step()
  await c.step()
  assert.deepEqual(c.closed, ['a'])
})

test('a restart of dominusd forgets no ended watch', async () => {
  const agents = [agent([mon(`[merged] ${PR}`)])]
  const c = closer(agents)
  await c.step()
  agents[0] = agent([])
  c.clock.now = IDLE_MS
  await closeOverWatches(c.w)()
  assert.deepEqual(c.closed, ['a'])
})

test('a monitor stays while it works, is open in a tab, or has a proposal, and closes after', async () => {
  let isWaiting = true
  let can: Closable = 'busy'
  const agents = [agent([mon(`[merged] ${PR}`)])]
  const c = closer(agents, { hasProposal: () => isWaiting, closable: () => can })
  await c.step()
  c.clock.now = IDLE_MS
  await c.step()
  can = 'yes'
  await c.step()
  assert.deepEqual(c.closed, [], 'a proposal waits')
  isWaiting = false
  agents[0] = agent([], { pane: { pane: '%1' } as Agent['pane'] })
  await c.step()
  assert.deepEqual(c.closed, [], 'open in a tab')
  agents[0] = agent([], { stateSince: IDLE_MS })
  await c.step()
  assert.deepEqual(c.closed, [], 'only just idle')
  c.clock.now = 2 * IDLE_MS
  await c.step()
  assert.deepEqual(c.closed, ['a'])
})

test('a monitor whose pipeline failed stays until the user has read it', async () => {
  const agents = [pipe('[pipeline] failed "ci" on main')]
  const c = closer(agents)
  await c.step()
  c.clock.now = IDLE_MS
  await c.step()
  assert.deepEqual(c.closed, [])
  agents[0] = pipe('[pipeline] failed "ci" on main', { state: 'idle' })
  await c.step()
  assert.deepEqual(c.closed, ['a'])
})

test('a session that watches again is not over, and one the user reopened stays open', async () => {
  const agents = [agent([mon(`[merged] ${PR}`)])]
  const c = closer(agents)
  await c.step()
  agents[0] = agent([mon('[watch] on', { state: 'watching', ended: null })])
  c.clock.now = IDLE_MS
  await c.step()
  agents[0] = agent([])
  await c.step()
  assert.deepEqual(c.closed, [])

  agents[0] = agent([mon(`[merged] ${PR}`)])
  await c.step()
  c.clock.now = 2 * IDLE_MS
  await c.step()
  assert.deepEqual(c.closed, ['a'])
  c.clock.now = KEEP_MS
  await c.step()
  assert.deepEqual(c.closed, ['a'], 'reopened')
})

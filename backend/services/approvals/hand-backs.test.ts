import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import type { Agent, Monitor } from '../../agents/classify.ts'
import { Nudged } from '../../agents/nudge.ts'
import { readProposals } from '../../agents/proposals.ts'
import { logger } from '../../core/log.ts'
import { typedByUser } from '../../core/prompts/monitor.ts'
import type { Context } from '../../server/context.ts'
import { askRoute } from '../../../tests/ask-route.ts'
import { REPO_NAME, pullUrl } from '../../../tests/fixtures/names.ts'
import { fileStore } from './engine.ts'
import { handBackTeller } from './hand-backs.ts'
import type { Approvals } from './open-engine.ts'
import { proposalRoutes } from './routes.ts'
import { proposalLists } from './summary.ts'
import type { Stored } from './types.ts'
import { watched } from './watched.ts'
import { watchedRoutes } from './watched-routes.ts'

const PR = { key: 'github.com/jd/gizmo#77', url: pullUrl(77), number: 77, forge: 'github', repo: REPO_NAME, ref: '#77' }
const WHAT = 'push p1 (feat · Push: 3 commits) approved without 1234567: drop those commits from feat, run the checks the change reaches, then propose the push again'
const AT = 1_000_000

const agent = (o: Partial<Agent> = {}): Agent => ({ id: 's-1', jobId: 'j-1', title: 'Retry payouts', state: 'idle', monitors: [], pane: null, ...o }) as unknown as Agent
const monitor = (state: Monitor['state'], command = `dominus-watch-pr ${pullUrl(77)}`): Monitor => ({ kind: 'pr-babysit', command, state }) as unknown as Monitor

function world(t: { after: (fn: () => void) => void }) {
  const dir = mkdtempSync(join(tmpdir(), 'hand-backs-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = fileStore(dir)
  const put = (o: Partial<Stored> = {}): void => store.save({ id: 'p1', kind: 'push', status: 'handed', at: AT, title: 'feat · Push: 3 commits', key: 'push', session: 's-1', claude_session: 's-1', pane: '', local: 'feat', pr: PR, result: { ok: true, message: 'ok', at: AT, drop: ['1234567890'] }, ...o })
  const said: string[] = []
  const s = { agents: [agent()] as Agent[] | null, answer: { how: Nudged.Sent, err: '' } as Nudged, now: AT + 60_000 }
  const teller = () =>
    handBackTeller({
      kept: watched(store),
      agents: () => s.agents,
      tell: async (_, prompt) => {
        said.push(prompt)
        return s.answer
      },
      now: () => s.now,
      log: { info: () => {}, warn: () => {} },
    })
  const isUntold = (): boolean | undefined => proposalLists(readProposals(dir), s.agents ?? [], () => []).handed[0]?.isUntold
  return { s, said, put, store, teller, isUntold, look: teller() }
}

test('a push approved without some of its commits is told to its idle session, once, and then leaves', async t => {
  const w = world(t)
  w.put()
  assert.equal(w.isUntold(), undefined)
  await w.look()
  await w.look()
  assert.equal(w.said.length, 1)
  assert.ok(w.said[0].endsWith(WHAT), w.said[0])
  assert.deepEqual(typedByUser(w.said), [], 'a monitor’s handoff quotes it as the user’s own words')
  assert.equal(w.store.load('p1'), null)
})

test('only a hand-back nobody else tells is sent: not one whose PR the session still watches, nor one it heard from its own call', async t => {
  const kept = [
    ['its watcher tells it', [agent({ monitors: [monitor('watching')] })], {}],
    ['its Antigravity watch tells it', [agent({ monitors: [monitor('watching', '')] })], {}],
    ['it is at work', [agent({ state: 'working' })], {}],
    ['it waits on the user', [agent({ state: 'needs' })], {}],
    ['its cut turn is carried on first', [agent({ cut: true })], {}],
    ['its own call told it', [agent()], { reported: true }],
    ['it was rejected', [agent()], { status: 'rejected' }],
    ['it waits for the user', [agent()], { status: 'pending' }],
    ['a watcher may be about to', [agent()], { result: { ok: true, at: AT + 55_000, drop: ['1234567890'] } }],
  ] as const
  await Promise.all(
    kept.map(async ([why, agents, more]) => {
      const w = world(t)
      w.put(more)
      w.s.agents = [...agents]
      await w.look()
      assert.deepEqual(w.said, [], why)
      assert.notEqual(w.isUntold(), true, why)
    }),
  )
  await Promise.all(
    [monitor('ended'), monitor('stale'), monitor('watching', `dominus-watch-pr ${pullUrl(78)}`)].map(async over => {
      const w = world(t)
      w.put()
      w.s.agents = [agent({ monitors: [over] })]
      await w.look()
      assert.equal(w.said.length, 1, over.state)
    }),
  )
})

test('a session that is gone, stopped or out of reach is said on the card, and one that comes back hears it', async t => {
  const w = world(t)
  w.put()
  w.s.agents = []
  await w.look()
  assert.deepEqual([w.said, w.isUntold()], [[], true])
  w.s.agents = [agent({ stopped: true })]
  await w.look()
  assert.deepEqual([w.said, w.isUntold()], [[], true])
  w.s.agents = [agent()]
  assert.equal(w.isUntold(), undefined)
  await w.look()
  assert.equal(w.said.length, 1)
  await Promise.all(
    [Nudged.Failed, Nudged.NoWay].map(async how => {
      const x = world(t)
      x.put()
      x.s.answer = { how, err: 'no' }
      await x.look()
      await x.look()
      await x.teller()()
      assert.deepEqual([x.said.length, x.isUntold()], [1, true], how)
    }),
  )
})

test('a prompt box with the user’s own text in it is tried again, and a message cut off by a restart is not sent twice', async t => {
  const w = world(t)
  w.put()
  w.s.answer = { how: Nudged.Busy, err: '' }
  await w.look()
  assert.equal(w.isUntold(), undefined)
  w.s.answer = { how: Nudged.Sent, err: '' }
  await w.look()
  assert.deepEqual([w.said.length, w.store.load('p1')], [2, null])
  const x = world(t)
  x.put({ telling: 'sending' })
  await x.look()
  assert.deepEqual([x.said, x.isUntold()], [[], true])
})

test('what the session read with its own call counts as told, and only a hand-back does', t => {
  const w = world(t)
  w.put()
  watched(w.store).heard('p1')
  assert.equal(w.store.load('p1')?.reported, true)
  w.put({ status: 'pending' })
  watched(w.store).heard('p1')
  assert.equal(w.store.load('p1')?.reported, undefined)
})

test('over the API: reading a hand-back with its own tool counts as told, the app reading it does not, and a watcher sees a scheduled retry', async t => {
  const state = mkdtempSync(join(tmpdir(), 'hand-backs-api-'))
  const was = process.env.XDG_STATE_HOME
  process.env.XDG_STATE_HOME = state
  t.after(() => {
    if (was === undefined) delete process.env.XDG_STATE_HOME
    else process.env.XDG_STATE_HOME = was
    rmSync(state, { recursive: true, force: true })
  })
  const store = fileStore()
  const base = { at: AT, title: 'T', session: 's-1', claude_session: 's-1', pr: PR, key: 'push' }
  store.save({ ...base, id: 'p1', kind: 'push', status: 'handed', result: { ok: true, message: 'ok', at: AT, drop: ['1234567890'] } })
  store.save({ ...base, id: 'p2', kind: 'retry', status: 'scheduled', pr: { ...PR, key: 'github.com/jd/gizmo/pipelines/5' } })
  const ctx = { log: logger('approvals'), agents: () => [agent()] } as unknown as Context
  const routes = [...proposalRoutes(ctx, { engine: {}, history: {} } as unknown as Approvals, () => []).routes, ...watchedRoutes(ctx, { propose: async () => assert.fail() }).routes]
  const read = (caller?: Agent) => askRoute(routes, 'GET /v1/proposals/{proposalId}', { params: { proposalId: 'p1' }, caller })
  await read()
  assert.equal(store.load('p1')?.reported, undefined)
  await read(agent())
  assert.equal(store.load('p1')?.reported, true)
  const outcomes = async (pr: string) => JSON.parse(JSON.stringify(await askRoute(routes, 'GET /v1/watched/outcomes', { query: String(new URLSearchParams({ pr, session: 's-9' })) }))).json
  assert.deepEqual(await outcomes('github.com/jd/gizmo/pipelines/5'), { outcomes: [], isRetryScheduled: true })
  assert.deepEqual(await outcomes(PR.key), { outcomes: [], isRetryScheduled: false })
})

test('a hand-back from just before the clock was set back is told without waiting for the old time', async t => {
  const w = world(t)
  w.put()
  w.s.now = AT - 3_600_000
  await w.look()
  assert.equal(w.said.length, 1)
})

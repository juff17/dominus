import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Context } from '../../server/context.ts'
import { fakeKind, pr, who, world } from './engine-fixture.test.ts'
import type { Approvals } from './open-engine.ts'
import type { Stored } from './types.ts'

const { engine } = await import('./engine.ts')
const { jobRunner } = await import('../../core/jobs.ts')
const { logger } = await import('../../core/log.ts')

type Held = { p: Stored; answer: (isDue: boolean) => void; fail: (err: Error) => void }

function scheduledWorld() {
  const checks: Held[] = []
  const runs: { id: string; end: (message?: string) => void }[] = []
  let isHolding = false
  const kind = fakeKind({
    build: async req => ({ kind: 'retry', title: 'Retry', key: `retry:${req.thing}`, pr: { ...pr, key: `github.com/jd/gizmo#${req.on}`, number: Number(req.on), title: 'Retry' } }),
    run: p => {
      if (!isHolding) return Promise.resolve({ message: 'Runs later', isLater: true })
      const { promise, resolve } = Promise.withResolvers<{ message: string; isLater?: boolean }>()
      runs.push({ id: p.id, end: (message = 'Did it') => resolve({ message, isLater: message === 'Runs later' }) })
      return promise
    },
    isDue: p => {
      const { promise, resolve, reject } = Promise.withResolvers<boolean>()
      checks.push({ p, answer: resolve, fail: reject })
      return promise
    },
  })
  const box = world(kind)
  const e = engine(box.w)
  const turn = () => new Promise<void>(r => setImmediate(r))
  const take = async (id: string, settle: (c: Held) => void) => {
    const mine = checks.filter(c => c.p.id === id)
    checks.splice(0, checks.length, ...checks.filter(c => c.p.id !== id))
    for (const c of mine) settle(c)
    await turn()
  }
  return {
    ...box,
    e,
    checks,
    ran: () => runs.map(r => r.id),
    schedule: async (thing: string, on = thing) => {
      isHolding = false
      const { p } = await e.propose({ kind: 'retry', thing, on }, who)
      assert.equal((await e.approve(p.id)).status, 'scheduled')
      isHolding = true
      return p.id
    },
    answer: (id: string, isDue: boolean) => take(id, c => c.answer(isDue)),
    fail: (id: string, err: Error) => take(id, c => c.fail(err)),
    end: async (id: string, message?: string) => {
      for (const r of runs) if (r.id === id) r.end(message)
      await turn()
    },
    asked: (id: string) => checks.filter(c => c.p.id === id).length,
    turn,
    status: (id: string) => box.w.store.load(id)?.status,
  }
}

test('a scheduled approval that is stuck holds up no other one, now or at the next look, and is not started again', async () => {
  const s = scheduledWorld()
  try {
    const [stuck, other] = [await s.schedule('1'), await s.schedule('2')]
    const first = s.e.tick()
    await s.answer(stuck, true)
    await s.answer(other, true)
    assert.deepEqual(s.ran(), [stuck, other])
    await s.end(other)
    assert.equal(s.status(other), 'done')
    const later = await s.schedule('3')
    for (let i = 0; i < 3; i++) void s.e.tick()
    assert.equal(s.asked(stuck), 0, 'one that runs is not checked')
    await s.answer(later, true)
    await s.end(later)
    assert.equal(s.status(later), 'done')
    assert.deepEqual(s.ran(), [stuck, other, later])
    let isSettled = false
    void s.e.settled().then(() => (isSettled = true))
    await s.turn()
    assert.equal(isSettled, false, 'a stop waits for the one that runs')
    await s.end(stuck)
    assert.deepEqual([isSettled, s.status(stuck), await first], [true, 'done', 2])
    assert.deepEqual(s.ran(), [stuck, other, later])
  } finally {
    s.done()
  }
})

test('a due check that is stuck holds up no other approval, is not asked twice, and starts its approval once', async () => {
  const s = scheduledWorld()
  try {
    const [stuck, other, onSamePr] = [await s.schedule('1', '77'), await s.schedule('2', '78'), await s.schedule('3', '77')]
    void s.e.tick()
    await s.answer(other, true)
    await s.answer(onSamePr, true)
    assert.deepEqual(s.ran(), [other, onSamePr])
    await s.end(other)
    await s.end(onSamePr)
    for (let i = 0; i < 4; i++) void s.e.tick()
    assert.equal(s.asked(stuck), 1)
    await s.answer(stuck, true)
    assert.deepEqual(s.ran(), [other, onSamePr])
    void s.e.tick()
    assert.equal(s.asked(stuck), 1, 'its PR had one run in that look, so the next look asks again')
    await s.answer(stuck, true)
    for (let i = 0; i < 4; i++) void s.e.tick()
    assert.equal(s.asked(stuck), 0)
    await s.end(stuck)
    for (let i = 0; i < 4; i++) void s.e.tick()
    assert.equal(s.asked(stuck), 0)
    assert.deepEqual([s.ran(), s.status(stuck)], [[other, onSamePr, stuck], 'done'])
  } finally {
    s.done()
  }
})

test('one look starts one approval for each PR, and the next look the other', async () => {
  const s = scheduledWorld()
  try {
    const [one, two] = [await s.schedule('1', '77'), await s.schedule('2', '77')]
    const first = s.e.tick()
    await s.answer(one, true)
    await s.answer(two, true)
    await s.end(one)
    assert.deepEqual([s.ran(), await first], [[one], 1])
    const next = s.e.tick()
    await s.answer(two, true)
    await s.end(two)
    assert.deepEqual([s.ran(), await next], [[one, two], 1])
  } finally {
    s.done()
  }
})

test('an approval that must wait again after its check is asked once more by the next look, never by one already under way', async () => {
  const s = scheduledWorld()
  try {
    const id = await s.schedule('1')
    const looks = [s.e.tick(), s.e.tick(), s.e.tick()]
    await s.answer(id, true)
    await s.end(id, 'Runs later')
    assert.deepEqual([s.status(id), s.ran(), await Promise.all(looks)], ['scheduled', [id], [1, 0, 0]])
    const next = s.e.tick()
    assert.equal(s.asked(id), 1)
    await s.answer(id, true)
    await s.end(id)
    assert.deepEqual([s.status(id), s.ran(), await next], ['done', [id, id], 1])
  } finally {
    s.done()
  }
})

test('an engine has something scheduled from its approval until it ran, which keeps dominusd up', async () => {
  const s = scheduledWorld()
  try {
    assert.equal(s.e.hasScheduled(), false)
    const id = await s.schedule('1')
    assert.equal(s.e.hasScheduled(), true)
    void s.e.tick()
    await s.answer(id, true)
    await s.end(id)
    assert.deepEqual([s.status(id), s.e.hasScheduled()], ['done', false])
  } finally {
    s.done()
  }
})

test('a check that fails late lets its approval be checked again, and one canceled or withdrawn while it is checked never runs', async () => {
  const s = scheduledWorld()
  try {
    const [failing, canceled, withdrawn] = [await s.schedule('1'), await s.schedule('2'), await s.schedule('3')]
    const look = s.e.tick()
    await s.fail(failing, new Error('HTTP 502'))
    assert.equal((await s.e.reject(canceled)).ok, true)
    assert.equal(s.e.withdraw(withdrawn).ok, true)
    await s.answer(canceled, true)
    await s.answer(withdrawn, true)
    await look
    assert.deepEqual([s.ran(), s.status(canceled), s.status(withdrawn)], [[], 'rejected', undefined])
    void s.e.tick()
    assert.equal(s.asked(failing), 1)
    await s.answer(failing, true)
    await s.end(failing)
    assert.deepEqual([s.ran(), s.status(failing)], [[failing], 'done'])
  } finally {
    s.done()
  }
})

test('two dominusds that both find an approval due send it once, during a restart too', async () => {
  const s = scheduledWorld()
  try {
    const next = engine(s.w)
    const [during, after] = [await s.schedule('1'), await s.schedule('2')]
    void s.e.tick()
    void next.tick()
    assert.deepEqual([s.asked(during), s.asked(after)], [2, 2])
    await s.answer(during, true)
    assert.deepEqual(s.ran(), [during])
    const [mine, theirs] = s.checks.splice(0)
    mine?.answer(true)
    await s.turn()
    await s.end(after)
    theirs?.answer(true)
    await s.turn()
    await s.end(during)
    assert.deepEqual([s.ran(), s.status(during), s.status(after)], [[during, after], 'done', 'done'])
  } finally {
    s.done()
  }
})

test('the job that runs scheduled approvals starts the next ones while one is stuck, and says when a look fails', async t => {
  const { proposalRoutes } = await import('./routes.ts')
  t.mock.timers.enable({ apis: ['setInterval'] })
  const s = scheduledWorld()
  let published = 0
  const failed: [string, unknown][] = []
  const log = { ...logger('dominusd'), error: (message: string, fields?: { err?: unknown }) => void failed.push([message, fields?.err]) }
  const { jobs } = proposalRoutes({ log, publish: () => void published++ } as Context, { engine: s.e, history: {} as Approvals['history'] }, () => [])
  const runner = jobRunner(jobs ?? [], logger('jobs'))
  try {
    runner.start()
    const stuck = await s.schedule('1')
    t.mock.timers.tick(30_000)
    await s.answer(stuck, true)
    assert.deepEqual(s.ran(), [stuck])
    const other = await s.schedule('2')
    t.mock.timers.tick(30_000)
    await s.answer(other, true)
    assert.deepEqual(s.ran(), [stuck, other])
    await s.end(other)
    assert.deepEqual([s.status(other), s.status(stuck), published], ['done', 'scheduled', 1])
    await s.end(stuck)
    assert.deepEqual([s.status(stuck), published], ['done', 2])
    const gone = new Error('EIO')
    s.w.store.every = () => {
      throw gone
    }
    t.mock.timers.tick(30_000)
    await s.turn()
    assert.deepEqual(failed, [['scheduled approvals failed', gone]])
  } finally {
    await runner.stop(1000)
    s.done()
  }
})

import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

import type { Agent } from '../../agents/classify.ts'
import type { Job } from '../../agents/stopped.ts'
import type { Logger } from '../../core/log.ts'
import { type CarryOnWorld, DEAD_MS, FRESH_MS, RESTED_MS, SETTLE_MS, WAITS_MS, carryOn } from './carry-on.ts'
import { Nudged } from '../../agents/nudge.ts'

const root = mkdtempSync(join(tmpdir(), 'carry-on-'))
after(() => rmSync(root, { recursive: true, force: true }))
let files = 0
const quiet = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } as unknown as Logger

const agent = (o: Partial<Agent> = {}): Agent => ({ id: 's1', jobId: 'j1', cwd: '/p/app', title: 'Fix login', pane: null, state: 'working', ...o }) as Agent
const working = agent()
const cut = agent({ state: 'done', cut: true })
const rested = agent({ state: 'done' })
const job = (o: Partial<Job> = {}): Job => ({ id: 'j1', sessionId: 's1', name: 'Fix login', nameSource: '', cwd: '/p/app', branch: '', startedAt: 0, live: false, state: 'done', ...o })

function hub(file = join(root, `in-work-${++files}.json`), o: Partial<CarryOnWorld> = {}) {
  const seen = { agents: [working] as Agent[] | null, jobs: [] as Job[] | null, now: 10_000_000, isOn: true, isOnline: true, isCut: true, how: Nudged.Sent as Nudged['how'], told: [] as string[], restarted: [] as string[], notes: [] as string[] }
  const c = carryOn({
    agents: () => seen.agents,
    jobs: () => seen.jobs,
    isOn: () => seen.isOn,
    isOnline: async () => seen.isOnline,
    wasCut: () => seen.isCut,
    nudge: async a => (seen.told.push(a.id), { how: seen.how, err: seen.how === Nudged.Failed ? 'no tmux' : '' }),
    restart: async id => (seen.restarted.push(id), { ok: true, err: '' }),
    note: (title, message) => void seen.notes.push(`${title}: ${message}`),
    file,
    now: () => seen.now,
    log: quiet,
    ...o,
  })
  const show = async (agents: Agent[] | null, ms = 1000) => {
    seen.agents = agents
    seen.now += ms
    c.look()
    await c.act()
  }
  const wait = async (ms: number, stepMs = 1000) => {
    for (let left = ms; left > 0; left -= stepMs) await show(seen.agents, Math.min(left, stepMs))
  }
  return { file, seen, c, show, wait }
}

test('an agent cut off while it worked is told to carry on once, as soon as the internet is back', async () => {
  const h = hub()
  h.seen.isOnline = false
  await h.show([working])
  await h.show([cut])
  await h.wait(3600_000, 60_000)
  assert.deepEqual(h.seen.told, [])
  assert.ok(h.c.isPending(), 'dominusd stays up for it')
  h.seen.isOnline = true
  await h.wait(SETTLE_MS)
  assert.deepEqual(h.seen.told, ['s1'])
  await h.show([working])
  assert.equal(h.c.isPending(), false)
})

test('the try is saved before the carry-on message goes out, so a dominusd that stops in between can’t send it again on every start', async () => {
  const file = join(root, `in-work-${++files}.json`)
  const onDisk: number[] = []
  const h = hub(file, {
    nudge: async a => {
      onDisk.push(Number(JSON.parse(readFileSync(file, 'utf8')).sessions[a.id]?.tries ?? 0))
      return { how: Nudged.Sent, err: '' }
    },
  })
  await h.show([working])
  await h.show([cut])
  await h.wait(SETTLE_MS + 1000)
  assert.deepEqual(onDisk, [1], 'Save the try before the carry-on message goes out. A dominusd that stops in between would otherwise send it again on every start, without limit.')
})

test('every kind of agent goes the same way, and each is told', async () => {
  const kinds = [{ id: 'bg' }, { id: 'tab', jobId: null, pane: { pane: '%1' } }, { id: 'monitor', watcher: true }, { id: 'draft', draftWriter: true }, { id: 'review', role: 'review' }] as Partial<Agent>[]
  const h = hub()
  await h.show(kinds.map(k => agent(k)))
  await h.show(kinds.map(k => agent({ ...k, state: 'idle', cut: true })))
  await h.wait(SETTLE_MS)
  assert.deepEqual(h.seen.told.sort(), ['bg', 'draft', 'monitor', 'review', 'tab'])
})

test('one never seen working, one that finished and one the user closed are left alone', async () => {
  const h = hub()
  await h.show([agent({ state: 'idle', cut: true })])
  await h.wait(60_000)
  await h.show([working])
  await h.show([rested])
  await h.wait(RESTED_MS)
  await h.show([cut])
  await h.wait(60_000)
  await h.show([working])
  h.c.closed('s1')
  await h.show([cut])
  await h.wait(60_000)
  assert.deepEqual(h.seen.told, [])
})

test('one the user closed mid-turn and reopened is left alone, but one that was in work still carries on after it starts up', async () => {
  const starting = agent({ isStarting: true })
  const reopened = hub()
  await reopened.show([working])
  reopened.c.closed('s1')
  await reopened.show([])
  await reopened.show([starting])
  await reopened.show([cut])
  await reopened.wait(60_000)
  assert.deepEqual(reopened.seen.told, [])
  const restarted = hub()
  await restarted.show([working])
  await restarted.show([starting])
  await restarted.show([cut])
  await restarted.wait(SETTLE_MS)
  assert.deepEqual(restarted.seen.told, ['s1'])
})

test('a transcript written a moment after the session went idle still counts', async () => {
  const h = hub()
  await h.show([working])
  await h.show([rested], 2000)
  await h.show([cut], 2000)
  await h.wait(SETTLE_MS)
  assert.deepEqual(h.seen.told, ['s1'])
})

test('after a reboot the next dominusd knows who was working, and waits for the restart', async () => {
  const before = hub()
  await before.show([working])
  const h = hub(before.file)
  h.seen.jobs = [job({ state: 'failed' })]
  await h.show([agent({ state: 'idle', stopped: true })])
  await h.wait(60_000)
  assert.deepEqual([h.seen.told, h.seen.restarted], [[], []])
  await h.show([cut])
  await h.wait(SETTLE_MS)
  assert.deepEqual(h.seen.told, ['s1'])
})

test('a session Claude Code closed while it was cut off is opened again first', async () => {
  const h = hub()
  await h.show([working])
  await h.show([cut], 1000)
  h.seen.jobs = [job()]
  await h.show([])
  await h.wait(DEAD_MS)
  assert.deepEqual([h.seen.restarted, h.seen.told], [['j1'], []])
  await h.show([cut])
  await h.wait(SETTLE_MS)
  assert.deepEqual(h.seen.told, ['s1'])
})

test('a session that finished, was stopped or is no longer listed is never opened again', async () => {
  for (const o of [{ jobs: [job()], isCut: false }, { jobs: [job({ state: 'stopped' })] }, { jobs: [] }]) {
    const h = hub()
    await h.show([working])
    Object.assign(h.seen, o)
    await h.show([])
    await h.wait(DEAD_MS * 3)
    assert.deepEqual([h.seen.restarted, h.c.isPending()], [[], false])
  }
})

test('one that keeps being cut off is tried less and less often, then handed to the user', async () => {
  const h = hub()
  await h.show([working])
  const at: number[] = []
  let was = 0
  for (let i = 0; i < 4000 && !h.seen.notes.length; i++) {
    await h.show([cut])
    if (h.seen.told.length === was) continue
    was = h.seen.told.length
    at.push(h.seen.now)
    await h.show([working])
  }
  const least = [15_000, 30_000, 60_000, 120_000]
  assert.equal(at.length, least.length + 1)
  assert.deepEqual(least.filter((ms, i) => at[i + 1] - at[i] < ms), [], 'each wait is at least twice the last')
  assert.match(h.seen.notes.join(), /^Fix login: .*kept being cut off/)
  await h.wait(3600_000, 60_000)
  assert.equal(h.seen.told.length, WAITS_MS.length)
})

test('a cut long after the last one starts the count again', async () => {
  const h = hub()
  for (let i = 0; i < WAITS_MS.length * 2; i++) {
    await h.show([working], FRESH_MS + 1000)
    await h.show([cut])
    await h.wait(SETTLE_MS)
  }
  assert.deepEqual([h.seen.told.length, h.seen.notes.length], [WAITS_MS.length * 2, 0])
})

test('a draft in the tab is never sent: it waits without using up a try', async () => {
  const h = hub()
  h.seen.how = Nudged.Busy
  await h.show([working])
  await h.show([cut])
  await h.wait(3600_000, 5000)
  assert.deepEqual(h.seen.notes, [])
  h.seen.how = Nudged.Sent
  const before = h.seen.told.length
  await h.wait(RESTED_MS + 2000)
  assert.equal(h.seen.told.length, before + 1)
})

test('a message that could not be sent is tried again, and the reason reaches the user', async () => {
  const h = hub()
  h.seen.how = Nudged.Failed
  await h.show([working])
  await h.show([cut])
  await h.wait(2 * 3600_000, 5000)
  assert.equal(h.seen.told.length, WAITS_MS.length)
  assert.match(h.seen.notes.join(), /no tmux/)
})

test('an agent closed, or the setting turned off, while others are being told is not told in its turn', async () => {
  const all = (o: Partial<Agent>) => ['s1', 's2', 's3'].map(id => agent({ id, ...o }))
  const toldWhen = async (stop: (h: ReturnType<typeof hub>) => void) => {
    const told: string[] = []
    const h: ReturnType<typeof hub> = hub(undefined, {
      nudge: async a => {
        told.push(a.id)
        stop(h)
        return { how: Nudged.Sent, err: '' }
      },
    })
    await h.show(all({ state: 'working' }))
    await h.show(all({ state: 'done', cut: true }))
    await h.wait(SETTLE_MS)
    return told
  }
  assert.deepEqual(await toldWhen(h => h.c.closed('s3')), ['s1', 's2'])
  assert.deepEqual(await toldWhen(h => void (h.seen.isOn = false)), ['s1'])
})

test('one whose process dies while it is cut off is not waited for, and carries on once it runs again', async () => {
  const h = hub()
  h.seen.isOnline = false
  await h.show([working])
  await h.show([cut])
  assert.deepEqual([h.c.isWaiting('s1'), h.c.isPending()], [true, true])
  h.seen.jobs = [job({ state: 'failed' })]
  await h.show([agent({ state: 'idle', stopped: true, failed: true })])
  assert.deepEqual([h.c.isWaiting('s1'), h.c.isPending()], [false, false])
  h.seen.isOnline = true
  await h.wait(DEAD_MS * 2)
  assert.deepEqual([h.seen.told, h.seen.restarted], [[], []])
  await h.show([cut])
  await h.wait(SETTLE_MS)
  assert.deepEqual(h.seen.told, ['s1'])
})

test('an agent closed while its message goes out is not kept in work', async () => {
  const h: ReturnType<typeof hub> = hub(undefined, {
    nudge: async a => {
      h.c.closed(a.id)
      return { how: Nudged.Busy, err: '' }
    },
  })
  await h.show([working])
  await h.show([cut])
  await h.wait(SETTLE_MS)
  assert.deepEqual(JSON.parse(readFileSync(h.file, 'utf8')).sessions, {})
})

test('switched off, nothing is told, restarted or kept running', async () => {
  const h = hub()
  h.seen.isOn = false
  await h.show([working])
  await h.show([cut])
  await h.wait(60_000)
  assert.deepEqual([h.seen.told, h.c.isPending(), h.c.isWaiting('s1')], [[], false, false])
  h.seen.jobs = [job()]
  await h.show([])
  await h.wait(DEAD_MS * 3)
  assert.deepEqual([h.seen.restarted, h.c.isPending()], [[], false])
  h.seen.isOn = true
  await h.wait(SETTLE_MS)
  assert.deepEqual(h.seen.restarted, ['j1'], 'on again, the same session is restarted')
})

const HOUR = 3_600_000

test('with the clock set back an hour, a cut agent is still told, and told again after the next cut', async () => {
  const h = hub()
  await h.show([working])
  await h.show([cut])
  await h.show([cut], -HOUR)
  await h.wait(SETTLE_MS)
  assert.deepEqual(h.seen.told, ['s1'])
  await h.show([cut], -HOUR)
  await h.wait(SETTLE_MS + WAITS_MS[1])
  assert.deepEqual(h.seen.told, ['s1', 's1'])
})

test('with the clock set back an hour, an agent whose process died is still opened again, and a rested one forgotten', async () => {
  const h = hub()
  h.seen.jobs = [job()]
  await h.show([working])
  await h.show([])
  await h.show([], -HOUR)
  await h.wait(DEAD_MS + 5000)
  assert.deepEqual(h.seen.restarted, ['j1'])
  const r = hub()
  await r.show([working])
  await r.show([rested])
  await r.show([rested], -HOUR)
  await r.wait(RESTED_MS)
  assert.deepEqual(JSON.parse(readFileSync(r.file, 'utf8')).sessions, {})
})

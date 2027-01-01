import assert from 'node:assert/strict'
import { test } from 'node:test'

import { type AgainResult, type Refused, createHolds, holdRestart } from './holds.ts'

const quiet = { info: () => {}, error: () => {} }

function world() {
  const trusted = new Set<string>()
  const ran: string[] = []
  let now = 0
  const holds = createHolds({ now: () => ++now, isTrusted: d => trusted.has(d), trust: d => void trusted.add(d), log: quiet })
  const one = (title: string, o: Partial<Refused> = {}): Refused => ({
    key: title,
    title,
    cwd: '/no/such/repo',
    isAuto: false,
    again: async (): Promise<AgainResult> => {
      ran.push(title)
      return { isOk: true, message: `started ${title}` }
    },
    ...o,
  })
  return { holds, trusted, ran, one }
}

test('one repo is one entry, whatever kinds of agent wait for it, oldest first', () => {
  const { holds, one } = world()
  assert.equal(holds.hold(one('worker')), 'Claude doesn’t trust /no/such/repo yet. Trust it on the Board to start worker')
  holds.hold(one('tester', { isAuto: true }))
  holds.hold(one('worker'))
  holds.hold(one('elsewhere', { cwd: '/no/other' }))
  assert.deepEqual(
    holds.list().map(r => [r.folder, r.starts.map(s => [s.title, s.isAuto])]),
    [
      ['/no/such/repo', [['worker', false], ['tester', true]]],
      ['/no/other', [['elsewhere', false]]],
    ],
  )
})

test('trusting a repo starts all that wait for it, and nothing else', async () => {
  const { holds, trusted, ran, one } = world()
  holds.hold(one('worker'))
  holds.hold(one('tester'))
  holds.hold(one('elsewhere', { cwd: '/no/other' }))
  const [{ id }] = holds.list()
  assert.deepEqual(await holds.trust(id), { isOk: true, message: 'Started 2 agents in /no/such/repo' })
  assert.deepEqual([[...trusted], ran], [['/no/such/repo'], ['worker', 'tester']])
  assert.deepEqual(
    holds.list().map(r => r.folder),
    ['/no/other'],
  )
  assert.equal(await holds.trust(id), null, 'an id that waits no more trusts nothing')
})

test('a start that fails again says why, and the rest still run', async () => {
  const { holds, ran, one } = world()
  holds.hold(one('worker', { again: () => Promise.reject(new Error('no claude')) }))
  holds.hold(one('tester'))
  assert.deepEqual(await holds.trust(holds.list()[0].id), { isOk: false, message: 'no claude' })
  assert.deepEqual(ran, ['tester'])
})

test('when the trust cannot be saved, the starts keep waiting', async () => {
  const { one } = world()
  const trust = () => {
    throw new Error('locked')
  }
  const holds = createHolds({ now: () => 1, isTrusted: () => false, trust, log: quiet })
  holds.hold(one('worker'))
  await assert.rejects(holds.trust(holds.list()[0].id), /locked/)
  assert.equal(holds.list().length, 1)
})

test('a dismissed automatic start stays quiet, and one you start asks again', async () => {
  const { holds, ran, one } = world()
  holds.hold(one('monitor', { isAuto: true }))
  holds.hold(one('worker'))
  assert.ok(holds.dismiss(holds.list()[0].id))
  assert.ok(!holds.dismiss('nothing'))
  assert.deepEqual(holds.list(), [])
  holds.hold(one('monitor', { isAuto: true }))
  assert.deepEqual(holds.list(), [])
  holds.hold(one('worker'))
  assert.deepEqual(
    holds.list()[0].starts.map(s => s.title),
    ['worker'],
  )
  await holds.trust(holds.list()[0].id)
  assert.deepEqual(ran, ['worker'], 'trusting the repo never starts what you dismissed')
})

test('a held start waits only while its repo is untrusted', () => {
  const { holds, trusted, one } = world()
  assert.equal(holds.waiting('monitor'), null)
  holds.hold(one('monitor', { isAuto: true }))
  assert.match(holds.waiting('monitor') ?? '', /doesn’t trust/)
  trusted.add('/no/such/repo')
  assert.equal(holds.waiting('monitor'), null)
  holds.drop('monitor')
  assert.deepEqual(holds.list(), [])
})

test('a restart is held only when trust refused it', () => {
  const { holds } = world()
  const a = { title: 'old one', cwd: '/no/such/repo', jobId: 'j1' }
  const again = async () => ({ isOk: true, message: '' })
  assert.equal(holdRestart(a, 'no such job', false, again, holds), null)
  assert.match(holdRestart(a, 'Workspace not trusted. Run `claude` in /no/such/repo once', false, again, holds) ?? '', /to start old one/)
})

test('a dismissal is kept only while its repo is untrusted and its start has not worked, and the oldest go past 200', () => {
  const { holds, trusted, one } = world()
  const keys = () => holds.dismissed().map(d => d.key)
  for (let i = 0; i < 205; i++) {
    holds.hold(one(`monitor ${i}`, { isAuto: true }))
    holds.dismiss(holds.list()[0].id)
  }
  assert.deepEqual([keys().length, keys()[0], keys().at(-1)], [200, 'monitor 5', 'monitor 204'])
  holds.drop('monitor 204')
  assert.equal(keys().at(-1), 'monitor 203', 'its start worked')
  holds.restore([], [{ key: 'other', folder: '/no/other' }])
  trusted.add('/no/third')
  holds.restore([], [{ key: 'third', folder: '/no/third' }])
  assert.equal(keys().at(-1), 'other', 'one trusted meanwhile is not taken back')
})

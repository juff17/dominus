import assert from 'node:assert/strict'
import { type TestContext, test } from 'node:test'
import { type Job, jobRunner } from './jobs.ts'

type Line = { level: string; message: string; fields: Record<string, unknown> }

function bench(t: TestContext, jobs: Job[], isDebug = true) {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] })
  let now = 1000
  t.mock.method(performance, 'now', () => now)
  const lines: Line[] = []
  const at = (level: string) => (message: string, fields: Record<string, unknown> = {}) => void lines.push({ level, message, fields })
  const runner = jobRunner(jobs, { enabled: () => isDebug, debug: at('debug'), warn: at('warn'), error: at('error') })
  return {
    runner,
    lines,
    pass: async (ms: number) => {
      now += ms
      t.mock.timers.tick(ms)
      await settled()
    },
    took: (ms: number) => void (now += ms),
  }
}
const settled = () => new Promise<void>(resolve => setImmediate(resolve))

test('a job runs once in each period, and its first run may come sooner', async t => {
  const runs: string[] = []
  const b = bench(t, [
    { name: 'plain', everyMs: 1000, run: () => runs.push('plain') },
    { name: 'early', everyMs: 1000, firstMs: 100, run: () => runs.push('early') },
  ])
  b.runner.start()
  assert.deepEqual(runs, [])
  await b.pass(100)
  assert.deepEqual(runs, ['early'])
  await b.pass(900)
  assert.deepEqual(runs, ['early', 'plain', 'early'])
  await b.pass(1000)
  assert.equal(runs.length, 5)
})

test('a job that takes longer than its period is never run twice at once, and keeps its beat', async t => {
  let ends = Promise.withResolvers<void>()
  let started = 0
  const b = bench(t, [{ name: 'slow', everyMs: 1000, run: () => (started++, ends.promise) }])
  b.runner.start()
  await b.pass(1000)
  await b.pass(1000)
  await b.pass(1500)
  assert.equal(started, 1)
  ends.resolve()
  await settled()
  assert.equal(started, 1, 'the beats it missed are not made up for')
  ends = Promise.withResolvers()
  await b.pass(500)
  assert.equal(started, 2)
})

test('a rested job runs at once, then a whole period after each run ends', async t => {
  let ends = Promise.withResolvers<void>()
  let started = 0
  const b = bench(t, [{ name: 'tick', everyMs: 1000, isRested: true, run: () => (started++, ends.promise) }])
  b.runner.start()
  assert.equal(started, 1)
  await b.pass(700)
  ends.resolve()
  await settled()
  ends = Promise.withResolvers()
  await b.pass(999)
  assert.equal(started, 1)
  await b.pass(1)
  assert.equal(started, 2)
})

test('an event runs the jobs it wakes, no sooner than their last run took, and one during a run asks for one more', async t => {
  let ends = Promise.withResolvers<void>()
  let started = 0
  let other = 0
  const b = bench(t, [
    { name: 'tick', everyMs: 60_000, isRested: true, wakeOn: ['changed'], run: () => (started++, ends.promise) },
    { name: 'other', everyMs: 60_000, wakeOn: ['closed'], run: () => other++ },
    { name: 'deaf', everyMs: 60_000, run: () => other++ },
  ])
  b.runner.start()
  b.took(300)
  ends.resolve()
  await settled()
  ends = Promise.withResolvers()
  b.runner.wake('changed')
  b.runner.wake('changed')
  await b.pass(299)
  assert.equal(started, 1, 'a run that took 300 ms rests as long')
  await b.pass(1)
  assert.equal(started, 2)
  b.runner.wake('changed')
  b.runner.wake('changed')
  ends.resolve()
  await settled()
  ends = Promise.withResolvers()
  await b.pass(0)
  assert.equal(started, 3)
  ends.resolve()
  await b.pass(1000)
  assert.equal(started, 3, 'two asks during one run are one more run')
  assert.equal(other, 0)
  b.runner.wake('closed')
  await b.pass(0)
  assert.equal(other, 1)
})

test('a failure is an error once a minute, then debug, and the job runs again', async t => {
  let isBroken = true
  const b = bench(t, [{ name: 'reads', everyMs: 20_000, run: async () => { if (isBroken) throw new Error('no network') } }])
  b.runner.start()
  const told = () => b.lines.filter(l => l.message === 'job failed').map(l => l.level)
  await b.pass(20_000)
  assert.deepEqual(b.lines.map(l => [l.level, l.message, l.fields.id]), [['debug', 'job started', 'reads'], ['error', 'job failed', 'reads']])
  await b.pass(20_000)
  await b.pass(20_000)
  assert.deepEqual(told(), ['error', 'debug', 'debug'])
  await b.pass(20_000)
  assert.deepEqual(told(), ['error', 'debug', 'debug', 'error'])
  isBroken = false
  await b.pass(20_000)
  assert.equal(b.lines.at(-1)?.message, 'job ended')
  isBroken = true
  await b.pass(20_000)
  assert.equal(told().at(-1), 'error', 'a failure after a good run is news')
})

const failures = (lines: Line[]) => lines.filter(l => l.message === 'job failed').map(l => [l.level, (l.fields.err as Error).message])

test('two errors that take turns are each an error once a minute, and both are news after a good run', async t => {
  let run = 0
  let isBroken = true
  const b = bench(t, [{ name: 'reads', everyMs: 10_000, run: () => { if (isBroken) throw new Error(run++ % 2 ? 'no login' : 'no network') } }])
  b.runner.start()
  // ast-grep-ignore: await-in-loop
  for (let i = 0; i < 6; i++) await b.pass(10_000)
  assert.deepEqual(failures(b.lines), [['error', 'no network'], ['error', 'no login'], ['debug', 'no network'], ['debug', 'no login'], ['debug', 'no network'], ['debug', 'no login']])
  await b.pass(10_000)
  await b.pass(10_000)
  assert.deepEqual(failures(b.lines).slice(-2), [['error', 'no network'], ['error', 'no login']], 'a minute after each was last an error')
  isBroken = false
  await b.pass(10_000)
  isBroken = true
  await b.pass(10_000)
  await b.pass(10_000)
  assert.deepEqual(failures(b.lines).slice(-2), [['error', 'no network'], ['error', 'no login']])
})

test('a job whose every error is new keeps only the newest of them in mind', async t => {
  let n = 0
  const b = bench(t, [{ name: 'reads', everyMs: 100, run: () => { throw new Error(`request ${n} failed`) } }])
  b.runner.start()
  const failsWith = async (next: number) => {
    n = next
    await b.pass(100)
    return failures(b.lines).at(-1)?.[0]
  }
  // ast-grep-ignore: await-in-loop
  for (let i = 0; i <= 50; i++) assert.equal(await failsWith(i), 'error')
  assert.equal(await failsWith(50), 'debug')
  assert.equal(await failsWith(1), 'debug')
  assert.equal(await failsWith(0), 'error', 'the oldest of 51 is forgotten')
})

test('a job still running after five minutes is a warning, once for each run', async t => {
  let ends = Promise.withResolvers<void>()
  const b = bench(t, [{ name: 'stuck', everyMs: 1000, run: () => ends.promise }, { name: 'quick', everyMs: 1000, run: () => {} }], false)
  b.runner.start()
  await b.pass(1000)
  await b.pass(299_999)
  assert.deepEqual(b.lines, [])
  await b.pass(1)
  const said = { level: 'warn', message: 'job still running', fields: { id: 'stuck', ms: 300_000 } }
  assert.deepEqual(b.lines, [said])
  await b.pass(900_000)
  assert.deepEqual(b.lines, [said])
  ends.resolve()
  await settled()
  ends = Promise.withResolvers()
  await b.pass(1000)
  await b.pass(300_000)
  assert.deepEqual(b.lines, [said, said])
})

test('a run that ended, or a runner that stopped, is not called stuck', async t => {
  const ends = Promise.withResolvers<void>()
  const b = bench(t, [{ name: 'slow', everyMs: 3_600_000, firstMs: 0, run: () => ends.promise }, { name: 'stuck', everyMs: 3_600_000, firstMs: 0, run: () => new Promise(() => {}) }], false)
  b.runner.start()
  await b.pass(0)
  await b.pass(200_000)
  ends.resolve()
  await settled()
  void b.runner.stop(1_000_000)
  await b.pass(200_000)
  assert.deepEqual(b.lines, [])
})

test('a job that throws before it waits is reported too', async t => {
  const b = bench(t, [{ name: 'reads', everyMs: 1000, run: () => { throw new Error('at once') } }], false)
  b.runner.start()
  await b.pass(1000)
  assert.deepEqual(b.lines.map(l => [l.level, l.message]), [['error', 'job failed']])
})

test('a stop ends every job and waits for the ones running', async t => {
  const ends = Promise.withResolvers<void>()
  let started = 0
  const b = bench(t, [
    { name: 'slow', everyMs: 1000, wakeOn: ['changed'], run: () => (started++, ends.promise) },
    { name: 'tick', everyMs: 1000, isRested: true, run: () => {} },
  ])
  b.runner.start()
  await b.pass(1000)
  let left: string[] | null = null
  void b.runner.stop(3000).then(names => (left = names))
  await b.pass(2999)
  assert.equal(left, null)
  ends.resolve()
  await settled()
  assert.deepEqual(left, [])
  b.runner.wake('changed')
  await b.pass(5000)
  assert.equal(started, 1)
})

test('a stuck job can’t hold a stop past its limit, and is named', async t => {
  const b = bench(t, [{ name: 'stuck', everyMs: 1000, run: () => new Promise(() => {}) }])
  b.runner.start()
  await b.pass(1000)
  let left: string[] | null = null
  void b.runner.stop(3000).then(names => (left = names))
  await b.pass(3000)
  assert.deepEqual(left, ['stuck'])
  assert.deepEqual(b.lines.at(-1), { level: 'warn', message: 'jobs still running', fields: { jobs: ['stuck'], ms: 3000 } })
})

test('two jobs can’t share a name', () => {
  const quiet = { enabled: () => false, debug: () => {}, warn: () => {}, error: () => {} }
  const same = { name: 'x', everyMs: 1, run: () => {} }
  assert.throws(() => jobRunner([same, same], quiet), /Two jobs are called x/)
})

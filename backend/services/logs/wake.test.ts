import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import type { Level, LogLine } from '../../core/logline.ts'
import type { LogHub } from './hub.ts'
import type { Listener } from './stream.ts'
import type { Status } from './types.ts'
import { type Marks, RuleError, Watch, type WakeEvent, type WakeRule, readRules, sayRule } from './wake.ts'
import { cpuMs } from '../../../tests/cpu.ts'

const PLACE = 'prod-1/ns/api'
const START = Date.parse('2026-12-16T12:00:00')
const MIN = 60_000
const live: Watch[] = []
afterEach(() => live.splice(0).forEach(w => w.close()))

function setup(rules: WakeRule[], o: { flood?: number; places?: string[]; marks?: Marks; now?: number; tail?: number } = {}) {
  let now = o.now ?? START
  const listeners: Listener[] = []
  let n = 0
  const hub = { open: (_p: unknown, l: Listener) => (listeners.push(l), { stream: { lines: [], status: null, problem: null, tail: o.tail ?? 1000 }, close: () => {} }) } as unknown as LogHub
  const watch = new Watch(hub, { from: START, marks: o.marks ?? null, now: () => now, timing: () => ({ gather: 0, hush: 120_000, flood: o.flood ?? 25 }) })
  live.push(watch)
  watch.set(o.places ?? [PLACE], rules)
  const listener: Listener = e => listeners[0]?.(e)
  const line = (text: string, level: Level = 'info', more: Partial<LogLine> = {}): LogLine => ({ ref: `L${++n}`, at: now, place: PLACE, pod: 'api-1', short: 'a', container: 'api', level, text, kind: 'line', head: null, ...more })
  const got: WakeEvent[][] = []
  const of = (i: number): WakeEvent[] => got[i] ?? []
  const wait = () => watch.take(e => got.push(e))
  return {
    watch,
    got,
    of,
    wait,
    line,
    say: (...lines: LogLine[]) => listener({ type: 'lines', lines }),
    sayAt: (i: number, ...lines: LogLine[]) => listeners[i]?.({ type: 'lines', lines }),
    status: (s: Partial<Status>) => listener({ type: 'status', status: { say: '', tone: 'ok', rollout: null, notReady: [], version: 'v2', ...s } as Status }),
    pass: (ms: number) => {
      now += ms
      watch.step()
    },
    settle: () => new Promise(r => setTimeout(r)),
  }
}

test('what it matches: a level and worse, a query, and only the first line of a trace', async () => {
  const s = setup([{ on: 'lines', level: 'warn' }, { on: 'lines', query: 'refund -test' }])
  s.wait()
  s.say(s.line('all fine'), s.line('refund test'), s.line('refund for 4410'), s.line('slow', 'warn'), s.line('boom', 'error'), s.line('  at x', 'error', { head: 'L5' }))
  await s.settle()
  assert.deepEqual(s.of(0).map(e => e.text), ['refund for 4410', 'slow', 'boom'])
})

test('lines from before it started never wake it', async () => {
  const s = setup([{ on: 'lines', level: 'error' }])
  s.wait()
  s.say(s.line('old', 'error', { at: START - 5000 }))
  await s.settle()
  assert.deepEqual(s.got, [])
})

test('the same message wakes it again only after longer and longer gaps, with how many came', async () => {
  const s = setup([{ on: 'lines', level: 'error' }])
  const wakes: number[] = []
  for (let min = 0; min < 180; min++) {
    if (!s.watch.isWaited) s.wait()
    s.say(s.line(`timeout after ${min} ms`, 'error'))
    await s.settle()
    if (s.got.length > wakes.length) wakes.push(min)
    s.pass(MIN)
  }
  assert.deepEqual(wakes, [0, 2, 10, 42, 102, 162])
  assert.ok((s.of(2)[0]?.count ?? 0) > 1)
})

test('an id after an underscore does not make the same error look new', async () => {
  const s = setup([{ on: 'lines', level: 'error' }])
  s.wait()
  s.say(s.line('{"msg":"card authorization failed","id":"pay_3ce08f0271"}', 'error'))
  await s.settle()
  s.wait()
  for (const id of ['pay_0384809e4a', 'pay_a1c70fdb71', 'pay_9f04b21c3d']) s.say(s.line(`{"msg":"card authorization failed","id":"${id}"}`, 'error'))
  await s.settle()
  assert.equal(s.got.length, 1)
})

test('quiet logs for a day wake nobody', async () => {
  const s = setup([{ on: 'lines', level: 'error' }, { on: 'pods' }])
  s.wait()
  for (let i = 0; i < 1440; i++) {
    s.say(s.line(`heartbeat ok n=${i}`))
    s.pass(MIN)
  }
  await s.settle()
  assert.deepEqual(s.got, [])
})

test('pods: a restart and a stalled rollout wake it, a rollout that goes well does not', async () => {
  const s = setup([{ on: 'pods' }])
  const rollout = { state: 'running' as const, version: 'v2', updated: 1, ready: 1, want: 3, startedAt: null, progressAt: START }
  s.wait()
  s.status({ rollout })
  s.status({ say: '3 ready' })
  await s.settle()
  assert.deepEqual(s.got, [])
  s.status({ rollout })
  s.status({ say: 'Rollout stalled 3m', rollout: { ...rollout, state: 'stalled' }, notReady: [{ pod: 'api-2', short: 'b', say: 'CrashLoopBackOff' }] })
  await s.settle()
  assert.match(s.of(0).map(e => e.text).join('\n') ?? '', /Rollout stalled 3m: api-2 \(CrashLoopBackOff\)/)
  s.wait()
  s.say(s.line('b restarted: OOMKilled, exit 137', 'warn', { kind: 'event' }))
  await s.settle()
  assert.equal(s.of(1)[0]?.kind, 'pods')
})

test('a digest: rates, the most common messages and the spread of number fields, then a fresh count', async () => {
  const s = setup([{ on: 'digest', everyMins: 15, fields: ['ms'] }])
  s.wait()
  for (let i = 1; i <= 100; i++) s.say(s.line(`GET /x ms=${i}`))
  s.say(s.line('boom', 'error'))
  await s.settle()
  assert.deepEqual(s.got, [])
  s.pass(15 * MIN)
  await s.settle()
  const text = s.of(0)[0]?.text ?? ''
  assert.match(text, /6\.73 lines a minute, 0\.07 errors a minute/)
  assert.match(text, /ms: middle 51, 95th percentile 96, 100 values/)
  assert.match(text, /100× GET \/x ms=1/)
  s.wait()
  s.pass(15 * MIN)
  await s.settle()
  assert.match(s.of(1)[0]?.text ?? '', /0 lines a minute.*\nNo lines at all/)
})

test('a time each day wakes it once, when the clock passes it', async () => {
  const s = setup([{ on: 'daily', at: '12:05' }])
  s.wait()
  s.pass(4 * MIN)
  s.pass(2 * MIN)
  s.pass(MIN)
  await s.settle()
  assert.deepEqual(s.got.map(g => g.map(e => e.text)), [['It is 12:05']])
})

test('a flood is cut, and it is told how much was left out', async () => {
  const s = setup([{ on: 'lines', level: 'error' }], { flood: 5 })
  s.wait()
  const words = 'alpha bravo charlie delta echo foxtrot golf hotel india'.split(' ')
  s.say(...words.map(x => s.line(`${x} failed`, 'error')))
  await s.settle()
  assert.equal(s.of(0).filter(e => e.kind === 'line').length, 5)
  assert.match(s.of(0).at(-1)?.text ?? '', /^4 more lines matched/)
})

test('a flood never pushes out a time of day, a digest or a crash that came after it', async () => {
  const s = setup([{ on: 'lines', level: 'error' }, { on: 'pods' }, { on: 'digest', everyMins: 5 }, { on: 'daily', at: '12:05' }], { flood: 5 })
  const words = 'alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima mike november oscar'.split(' ')
  s.say(...words.flatMap(a => words.map(b => s.line(`${a} ${b} failed`, 'error'))))
  s.status({ say: '3 ready' })
  s.status({ say: '3 of 3 not ready', tone: 'bad' })
  s.pass(6 * MIN)
  s.wait()
  await s.settle()
  assert.deepEqual(s.of(0).map(e => e.kind), ['line', 'line', 'line', 'line', 'line', 'pods', 'digest', 'daily', 'note'])
  assert.match(s.of(0).at(-1)?.text ?? '', /^220 more lines matched/)
})

test('a regex that hangs is switched off and told, and the other rules go on', async () => {
  const s = setup([{ on: 'lines', query: '/^(a+)+$/' }, { on: 'lines', level: 'error' }])
  s.wait()
  s.say(s.line(`${'a'.repeat(40)}!`), s.line('boom', 'error'))
  await s.settle()
  assert.deepEqual(s.of(0).map(e => e.kind), ['note', 'line'])
  s.wait()
  assert.ok(cpuMs(() => s.say(s.line(`${'a'.repeat(40)}!`))) < 200)
})

test('rules are read strictly and said in words', () => {
  assert.deepEqual(readRules([{ on: 'digest' }, { on: 'lines', level: 'error', query: ' x ' }]), [{ on: 'digest', everyMins: 15 }, { on: 'lines', level: 'error', query: 'x' }])
  assert.deepEqual(readRules([{ on: 'lines', level: 'error', query: 'refund' }, { on: 'digest', everyMins: 30, fields: ['ms'] }, { on: 'daily', at: '02:05' }]).map(sayRule), ['errors matching refund', 'a digest every 30 minutes, with ms', 'every day at 02:05'])
  for (const bad of [null, [], [{}], [{ on: 'lines', level: 'loud' }], [{ on: 'digest', everyMins: 1 }], [{ on: 'lines', level: 'error', query: 5 }], [{ on: 'pods', at: [] }], [{ on: 'pods', everyMins: 'x' }], [{ on: 'digest', fields: ['a', 'b', 'c', 'd'] }], Array(11).fill({ on: 'pods' })]) assert.throws(() => readRules(bad), RuleError)
})

const B = 'prod-1/ns/pay'
const ERRORS: WakeRule[] = [{ on: 'lines', level: 'error' }]

test('each place keeps its own mark: what one says late is not lost because another went on', async () => {
  const s = setup(ERRORS, { places: [PLACE, B] })
  s.wait()
  s.pass(60 * MIN)
  s.sayAt(0, s.line('fine'))
  s.sayAt(1, s.line('payments down during the gap', 'error', { at: START + 5 * MIN, place: B }))
  await s.settle()
  assert.deepEqual(s.of(0).map(e => e.text), ['payments down during the gap'])
})

test('after a restart it goes on from what it delivered, with nothing lost and nothing said twice', async () => {
  const a = setup(ERRORS, { places: [PLACE, B] })
  a.wait()
  const told = a.line('told', 'error')
  a.say(told)
  await a.settle()
  a.pass(MIN)
  const held = a.line('nobody was waiting', 'error')
  a.say(held)
  a.pass(MIN)
  a.say(a.line('fine'))
  const b = setup(ERRORS, { places: [PLACE, B], marks: a.watch.marks(), now: START + 10 * MIN })
  b.wait()
  b.sayAt(1, b.line('b is fine', 'info', { place: B }))
  b.say(told, held, b.line('while away', 'error', { at: START + 5 * MIN }))
  await b.settle()
  assert.deepEqual(b.of(0).map(e => e.text), ['nobody was waiting', 'while away'])
})

test('after a restart: a service that went bad, a digest and a time of day that passed are all told', async () => {
  const rules: WakeRule[] = [{ on: 'pods' }, { on: 'digest', everyMins: 15 }, { on: 'daily', at: '12:05' }]
  const a = setup(rules)
  a.status({ say: '3 ready' })
  a.pass(MIN)
  const b = setup(rules, { marks: a.watch.marks(), now: START + 20 * MIN })
  b.wait()
  b.status({ say: '3 of 3 not ready', tone: 'bad' })
  b.say(b.line('fine'))
  b.pass(1)
  await b.settle()
  assert.deepEqual(b.of(0).map(e => e.kind), ['pods', 'digest', 'daily'])
})

test('a service that goes fully down wakes it', async () => {
  const s = setup([{ on: 'pods' }])
  s.wait()
  s.status({ say: '3 ready' })
  s.status({ say: '3 of 3 not ready', tone: 'bad' })
  await s.settle()
  assert.deepEqual(s.of(0).map(e => e.text), ['3 of 3 not ready'])
})

test('a second wait ends the first one and says why', async () => {
  const s = setup(ERRORS)
  const ended: string[] = []
  s.watch.take(() => assert.fail('the first is gone'), why => ended.push(why))
  s.wait()
  s.say(s.line('boom', 'error'))
  await s.settle()
  assert.deepEqual([ended, s.got.length], [['replaced'], 1])
})

test('what is queued when dominusd stops is told after it starts: a service gone bad, a digest, a time of day', async () => {
  const rules: WakeRule[] = [{ on: 'pods' }, { on: 'digest', everyMins: 15 }, { on: 'daily', at: '12:05' }]
  const a = setup(rules)
  a.status({ say: '3 ready' })
  a.status({ say: '3 of 3 not ready', tone: 'bad' })
  a.pass(16 * MIN)
  const b = setup(rules, { marks: a.watch.marks(), now: START + 17 * MIN })
  b.wait()
  b.status({ say: '3 of 3 not ready', tone: 'bad' })
  b.say(b.line('fine'))
  b.pass(1)
  await b.settle()
  assert.deepEqual(b.of(0).map(e => e.kind), ['pods', 'digest', 'daily'])
})

test('the first digest after a stop covers the time it was down, once the lines of it are in', async () => {
  const rules: WakeRule[] = [{ on: 'digest', everyMins: 15 }]
  const a = setup(rules)
  a.say(a.line('x'))
  const b = setup(rules, { marks: a.watch.marks(), now: START + 40 * MIN })
  b.wait()
  b.pass(2000)
  await b.settle()
  assert.deepEqual(b.got, [], 'it waits for the lines')
  b.say(...Array.from({ length: 400 }, (_, i) => b.line('GET /x', 'info', { at: START + 1 + i * 6000 })))
  b.pass(1)
  await b.settle()
  assert.match(b.of(0)[0]?.text ?? '', /: (9\.9\d|10) lines a minute/)
})

test('lines that fell out of reach while it was down are told, container by container', async () => {
  const a = setup(ERRORS)
  a.say(a.line('x'))
  const b = setup(ERRORS, { marks: a.watch.marks(), now: START + 60 * MIN, tail: 10 })
  b.wait()
  const quiet = [b.line('quiet', 'info', { at: START - MIN, pod: 'api-2' })]
  const noisy = Array.from({ length: 10 }, (_, i) => b.line(`n ${i}`, i === 9 ? 'error' : 'info', { at: START + 50 * MIN + i }))
  b.say(...quiet, ...noisy)
  await b.settle()
  assert.ok(b.of(0).some(e => /were not checked/.test(e.text)))
})

test('a time of day passed while asleep or stopped over midnight is told in the morning, once', async () => {
  const HOUR = 60 * MIN
  const rules: WakeRule[] = [{ on: 'daily', at: '18:00' }]
  const texts = (s: ReturnType<typeof setup>) => s.got.flat().map(e => e.text)
  const slept = setup(rules, { now: START + 5 * HOUR })
  slept.pass(MIN)
  slept.wait()
  slept.pass(15 * HOUR)
  await slept.settle()
  slept.wait()
  slept.pass(MIN)
  await slept.settle()
  assert.deepEqual(texts(slept), ['The 18:00 check is late: it was due yesterday'])
  slept.pass(10 * HOUR)
  await slept.settle()
  assert.equal(texts(slept).at(-1), 'It is 18:00')
  const before = setup(rules, { now: START + 5 * HOUR })
  before.pass(MIN)
  const after = setup(rules, { marks: before.watch.marks(), now: START + 20 * HOUR })
  after.wait()
  after.pass(MIN)
  await after.settle()
  assert.equal(texts(after).length, 1)
  const fresh = setup(rules, { now: START + 20 * HOUR })
  fresh.wait()
  fresh.pass(MIN)
  await fresh.settle()
  assert.deepEqual(texts(fresh), [], 'a new watch owes nothing for yesterday')
})

test('a digest asked for later counts from when it was asked for, not from when the watch began', async () => {
  const s = setup(ERRORS)
  s.wait()
  s.pass(240 * MIN)
  s.watch.set([PLACE], [{ on: 'digest', everyMins: 15 }])
  for (let i = 0; i < 90; i++) s.say(s.line(`GET /x n=${i}`))
  s.pass(15 * MIN)
  await s.settle()
  assert.match(s.of(0)[0]?.text ?? '', /^16:00:00 to 16:15:00: 6 lines a minute/)
  s.watch.set([PLACE], ERRORS)
  s.pass(60 * MIN)
  s.watch.set([PLACE], [{ on: 'digest', everyMins: 15 }])
  s.wait()
  s.say(...Array.from({ length: 30 }, (_, i) => s.line(`GET /y n=${i}`)))
  s.pass(15 * MIN)
  await s.settle()
  assert.match(s.of(1)[0]?.text ?? '', /^17:15:00 to 17:30:00: 2 lines a minute/)
})

test('a digest taken away after a restart and asked for again waits its whole time', async () => {
  const digest: WakeRule[] = [{ on: 'digest', everyMins: 15 }]
  const a = setup(digest)
  const s = setup(digest, { marks: a.watch.marks(), now: START + 5 * MIN })
  s.wait()
  s.say(s.line('x'))
  s.watch.set([PLACE], ERRORS)
  s.pass(60 * MIN)
  s.watch.set([PLACE], digest)
  s.pass(14 * MIN)
  await s.settle()
  assert.deepEqual(s.got, [])
  s.pass(MIN)
  await s.settle()
  assert.equal(s.of(0)[0]?.kind, 'digest')
})

test('two digests each cover their own time', async () => {
  const s = setup([{ on: 'digest', everyMins: 15 }, { on: 'digest', everyMins: 60 }])
  for (let i = 0; i < 60; i++) {
    s.say(s.line(`GET /x n=${i}`), s.line(`GET /x n=${i}`))
    s.pass(MIN)
  }
  s.wait()
  await s.settle()
  const spans = s.of(0).map(e => e.text.split(',')[0])
  assert.deepEqual(spans, ['12:00:00 to 12:15:00: 2 lines a minute', '12:15:00 to 12:30:00: 2 lines a minute', '12:30:00 to 12:45:00: 2 lines a minute', '12:45:00 to 13:00:00: 2 lines a minute', '12:00:00 to 13:00:00: 2 lines a minute'])
})

test('with the clock set back an hour, a message that was hushed wakes it again after its two minutes', async () => {
  const s = setup([{ on: 'lines', level: 'error' }])
  s.wait()
  s.say(s.line('timeout', 'error'))
  await s.settle()
  s.wait()
  s.pass(-60 * MIN)
  s.say(s.line('timeout', 'error', { at: START + 1 }))
  await s.settle()
  assert.equal(s.got.length, 1)
  s.pass(2 * MIN)
  s.say(s.line('timeout', 'error', { at: START + 2 }))
  await s.settle()
  assert.equal(s.got.length, 2)
})

test('a digest comes within its interval after the clock was set back', async () => {
  const s = setup([{ on: 'digest', everyMins: 15 }])
  s.wait()
  s.pass(-60 * MIN)
  s.pass(14 * MIN)
  await s.settle()
  assert.equal(s.got.length, 0)
  s.pass(MIN)
  await s.settle()
  assert.deepEqual(s.of(0).map(e => e.kind), ['digest'])
})

test('a digest over the time the clock was set back gives the rates of the minutes that passed', async () => {
  const s = setup([{ on: 'digest', everyMins: 15 }])
  s.wait()
  s.pass(5 * MIN)
  s.say(...Array.from({ length: 30 }, (_, i) => s.line(`GET /${i}`)))
  s.pass(-60 * MIN)
  s.say(...Array.from({ length: 30 }, (_, i) => s.line(`GET /${i}`)))
  s.pass(15 * MIN)
  await s.settle()
  assert.match(s.of(0)[0]?.text ?? '', /^(?:10:59:59|11:00:00) to 11:20:00: 3 lines a minute/)
})

test('lines after the clock was set back still wake it, and so they do in the watch that takes over', async () => {
  const rules: WakeRule[] = [{ on: 'lines', level: 'error' }]
  const s = setup(rules)
  s.wait()
  s.say(s.line('all fine'))
  s.pass(MIN)
  const early = s.line('disk full', 'error')
  s.say(early)
  await s.settle()
  s.pass(-60 * MIN)
  s.wait()
  s.say(s.line('refused', 'error'))
  await s.settle()
  assert.deepEqual(s.got.map(g => g.map(e => e.text)), [['disk full'], ['refused']])
  s.pass(MIN)
  const next = setup(rules, { marks: s.watch.marks(), now: START - 57 * MIN })
  next.wait()
  next.say(early, next.line('killed', 'error'))
  await next.settle()
  assert.deepEqual(next.of(0).map(e => e.text), ['killed'], 'one it was told of is not told again')
})

test('a mark from before the clock was set back hides no new line, and says what was not checked', async () => {
  const rules: WakeRule[] = [{ on: 'lines', level: 'error' }]
  const marks: Marks = { places: { [PLACE]: { seen: START + 120 * MIN, tone: 'ok', isStalled: false } }, digests: {}, step: START }
  const s = setup(rules, { marks })
  s.wait()
  s.say(s.line('old', 'error', { at: START - 5000 }), s.line('told', 'error', { at: START + 119 * MIN }))
  s.pass(MIN)
  s.say(s.line('killed', 'error'))
  await s.settle()
  assert.deepEqual(s.of(0).map(e => e.kind), ['note', 'line'])
  assert.match(s.of(0)[0]?.text ?? '', /clock was set back/)
})

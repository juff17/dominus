import assert from 'node:assert/strict'
import { test } from 'node:test'
import { type Problem, createBalancer } from './balancer.ts'
import { type Groups, type Use, Weight } from './groups.ts'

const GB = 1024 ** 3
const AGENT = '/agents/a'
const quiet = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, enabled: () => false } as never
type Box = Use & { ready: number; command: string; pid: number; weight: number; at: number }

type Look = () => Box
type Using = readonly [Look, number]

function world({ kept = {} as unknown } = {}) {
  const s = { isReady: true, isSafe: false, canSave: true, canMove: true, inOut: 0, now: 1_000_000, isOn: true, used: 0, busy: [] as boolean[], kept, limits: [] as boolean[], told: [] as (Problem | null)[], isLeftOn: false, adopted: [] as number[] }
  const fresh: { pid: number; command: string }[] = []
  const boxes = new Map<string, Box>()
  let pid = 100
  const groups: Groups = {
    ready: async isOn => {
      s.limits.push(isOn)
      return s.isReady
    },
    adopt: async p => {
      s.adopted.push(p)
      return s.canMove
    },
    stepOut: async () => void s.inOut++,
    agents: () => [{ path: AGENT, pid: 1 }],
    commands: () => [...boxes].map(([path, b]) => ({ path, pid: b.pid, startedAt: b.at })),
    started: () => fresh.splice(0).map(f => ({ pid: f.pid, pids: [f.pid], cwd: '/srv', argv: ['/bin/zsh', '-c', `true && eval '${f.command}'`] })),
    take: (_, x, at) => {
      const path = `${AGENT}/cmd-${x.pid}`
      boxes.set(path, { seconds: 0, killed: 0, ready: 0, memory: 0, isEmpty: false, isPaused: false, command: x.argv[2], pid: x.pid, weight: Weight.Fresh, at })
      return { path, pid: x.pid, startedAt: at }
    },
    use: path => boxes.get(path) ?? null,
    wanting: path => boxes.get(path)?.ready ?? 0,
    used: () => s.used,
    setWeight: (path, weight) => Object.assign(boxes.get(path) ?? {}, { weight }),
    setPaused: (path, isPaused) => {
      if (isPaused && s.isSafe) return false
      Object.assign(boxes.get(path) ?? {}, { isPaused })
      return true
    },
    remove: path => void boxes.delete(path),
  }
  const open = () => createBalancer({
    groups, cores: 16, memory: 32 * GB, freeMemory: () => 24 * GB, isOn: () => s.isOn, agentPids: async () => [1], kept: () => s.kept,
    keep: book => {
      if (!s.canSave) throw new Error('disk full')
      s.kept = structuredClone(book)
    }, markBusy: b => void s.busy.push(b), isLeftOn: () => s.isLeftOn, markOn: on => void (s.isLeftOn = on), tell: problem => void s.told.push(problem), log: quiet, now: () => s.now,
  })
  const balancer = open()
  const run = (command: string): Look => {
    const mine = ++pid
    fresh.push({ pid: mine, command })
    return () => {
      const b = boxes.get(`${AGENT}/cmd-${mine}`)
      assert.ok(b, `${command} has no group`)
      return b
    }
  }
  const pass = async (ms: number, spent: readonly Using[] = []): Promise<void> => {
    for (let t = 0; t < ms; t += 500) {
      s.now += 500
      for (const [b, cores] of spent) if (!b().isPaused) b().seconds += cores / 2
      await balancer.tick()
    }
  }
  const teach = async (command: string, cores: number): Promise<void> => {
    for (let i = 0; i < 3; i++) {
      const b = run(command)
      await pass(500)
      await pass(6000, [[b, cores]])
      b().isEmpty = true
      await pass(500)
    }
  }
  return { s, balancer, run, pass, teach, boxes, open, ask: (command: string, id = command) => balancer.turn({ id, command, cwd: '/srv' }) }
}

test('a heavy command loses its priority, and a quick one keeps it', async () => {
  const w = world()
  const heavy = w.run('make check')
  const quick = w.run('ls')
  await w.pass(500)
  await w.pass(4000, [[heavy, 8], [quick, 0.1]])
  assert.equal(heavy().weight, Weight.Heavy)
  assert.equal(quick().weight, Weight.Fresh)
})

test('what a command wants is learned even while others take the processor from it', async () => {
  const w = world()
  for (let i = 0; i < 3; i++) {
    const starved = w.run('make check')
    await w.pass(500)
    starved().ready = 14
    await w.pass(10_000, [[starved, 0.5]])
    assert.equal(starved().weight, Weight.Heavy)
    starved().isEmpty = true
    await w.pass(500)
  }
  w.run('make check')
  await w.pass(500)
  assert.equal(w.ask('make check'), false)
})

test('a command learned as heavy waits for another heavy one, and a quick one never does', async () => {
  const w = world()
  await w.teach('make check', 13)
  const first = w.run('make check')
  await w.pass(500)
  assert.equal(w.ask('ls'), true)
  assert.equal(w.ask('make check'), false)
  await w.pass(2000, [[first, 13]])
  assert.equal(w.ask('make check'), false)
  first().isEmpty = true
  await w.pass(500)
  assert.equal(w.ask('make check'), true)
})

test('two that ask in the same moment don’t both start, and the one that asked first goes first', async () => {
  const w = world()
  await w.teach('make check', 13)
  assert.equal(w.ask('make check', 'one'), true)
  assert.equal(w.ask('make check', 'two'), false)
  assert.equal(w.ask('make check', 'three'), false)
  await w.pass(2500)
  w.ask('make check', 'two')
  await w.pass(1000)
  assert.equal(w.ask('make check', 'three'), false)
  assert.equal(w.ask('make check', 'two'), true)
})

test('a turn whose agent is gone is dropped, and one that waited five minutes starts', async () => {
  const w = world()
  await w.teach('make check', 13)
  const first = w.run('make check')
  await w.pass(500)
  assert.equal(w.ask('make check', 'gone'), false)
  await w.pass(4000, [[first, 13]])
  assert.equal(w.ask('make check', 'next'), false)
  first().isEmpty = true
  await w.pass(500)
  assert.equal(w.ask('make check', 'next'), true, 'the one that is gone still holds the line')
  const other = w.run('make check')
  await w.pass(500)
  await w.pass(4000, [[other, 13]])
  let answer = false
  let waited = 0
  while (!answer && waited < 400_000) {
    answer = w.ask('make check', 'kept')
    if (!answer) await w.pass(1000, [[other, 13]])
    waited += 1000
  }
  assert.ok(answer && waited > 299_000 && waited < 303_000, `${waited}`)
})

test('the hook is told to ask only while something heavy runs', async () => {
  const w = world()
  await w.teach('make check', 13)
  assert.equal(w.s.busy.at(-1), false)
  const b = w.run('make check')
  await w.pass(500)
  assert.equal(w.s.busy.at(-1), true)
  b().isEmpty = true
  await w.pass(500)
  assert.equal(w.s.busy.at(-1), false)
})

test('short memory pauses the newest heavy command, and closing Dominus lets it go on', async () => {
  const w = world()
  const old = w.run('make one')
  await w.pass(1000)
  const late = w.run('make two')
  await w.pass(500)
  await w.pass(5000, [[old, 6], [late, 6]])
  w.s.used = 24 * GB
  await w.pass(500)
  assert.deepEqual([old().isPaused, late().isPaused], [false, true])
  w.balancer.close()
  assert.equal(late().isPaused, false)
  await w.balancer.tick()
  assert.equal(late().isPaused, false)
})

test('a command left paused by a Dominus that crashed goes on when the next one starts', async () => {
  const w = world()
  const b = w.run('make one')
  await w.pass(500)
  b().isPaused = true
  const next = w.open()
  w.s.now += 500
  await next.tick()
  assert.equal(b().isPaused, false)
})

test('turned off, it lets everything go and takes the limits away, and never touches a system that had none', async () => {
  const w = world()
  const heavy = w.run('make check')
  await w.pass(500)
  await w.pass(4000, [[heavy, 8]])
  w.s.isOn = false
  await w.pass(1000)
  assert.equal(heavy().weight, Weight.Fresh)
  assert.deepEqual(w.s.limits, [true, false])
  assert.equal(w.ask('make check'), true)
  assert.equal(w.s.isLeftOn, false)
  const never = world()
  never.s.isOn = false
  await never.pass(2000)
  assert.deepEqual(never.s.limits, [])
  assert.deepEqual(never.s.adopted, [])
})

test('limits left by a Dominus that ended before it was turned off are taken away at the next start', async () => {
  const w = world()
  const b = w.run('make one')
  await w.pass(500)
  b().isPaused = true
  w.s.isOn = false
  await w.open().tick()
  assert.deepEqual(w.s.limits, [true, false])
  assert.equal(b().isPaused, false)
})

test('what it learned is kept for the next start', async () => {
  const w = world()
  await w.teach('make check', 13)
  w.balancer.close()
  const next = world({ kept: w.s.kept })
  await next.pass(500)
  assert.equal(next.ask('make check', 'one'), true)
  assert.equal(next.ask('make check', 'two'), false)
})

async function taught() {
  const w = world()
  await w.teach('make check', 13)
  w.balancer.close()
  return w.s.kept
}

test('where the limits can’t be set, the user is told once, every command starts, and the note goes once they can', async () => {
  const w = world({ kept: await taught() })
  w.s.isReady = false
  await w.pass(130_000)
  assert.deepEqual(w.s.told, ['notLimited'])
  assert.ok(w.s.limits.length >= 2 && w.s.limits.length <= 4, `${w.s.limits.length} tries`)
  assert.deepEqual([w.ask('make check', 'one'), w.ask('make check', 'two')], [true, true])
  w.s.isReady = true
  await w.pass(61_000)
  assert.deepEqual(w.s.told, ['notLimited', null])
})

test('limits that couldn’t be taken away are tried again until they are, and the user is told', async () => {
  const w = world()
  await w.pass(1000)
  w.s.isOn = false
  w.s.isReady = false
  await w.pass(30_000)
  assert.deepEqual([w.s.limits, w.s.told, w.s.isLeftOn], [[true, false], ['notFreed'], true])
  w.s.isReady = true
  await w.pass(61_000)
  assert.deepEqual([w.s.limits, w.s.told, w.s.isLeftOn], [[true, false, false], ['notFreed', null], false])
  await w.pass(61_000)
  assert.equal(w.s.limits.length, 3)
})

test('turned on and off again, it limits and lets go each time', async () => {
  const w = world({ kept: await taught() })
  for (const isOn of [true, false, true, false]) {
    w.s.isOn = isOn
    await w.pass(1000)
    w.ask('make check', 'one')
    assert.equal(w.ask('make check', 'two'), !isOn)
  }
  assert.deepEqual(w.s.limits, [true, false, true, false])
})

test('what it learned can’t be saved, and the limits still go', async () => {
  const w = world()
  await w.teach('make check', 13)
  w.s.canSave = false
  w.s.isOn = false
  await w.pass(1000)
  assert.deepEqual(w.s.limits, [true, false])
})

test('a command a crash left paused goes on even while the limits can’t be set', async () => {
  const w = world()
  const b = w.run('make one')
  await w.pass(500)
  b().isPaused = true
  w.s.isReady = false
  await w.open().tick()
  assert.equal(b().isPaused, false)
})

test('a pause something else made ends after a minute too', async () => {
  const w = world()
  const old = w.run('make old')
  const b = w.run('make one')
  await w.pass(500)
  await w.pass(5000, [[old, 6]])
  w.s.used = 26 * GB
  b().isPaused = true
  await w.pass(50_000, [[old, 6]])
  assert.equal(b().isPaused, true)
  await w.pass(12_000, [[old, 6]])
  assert.equal(b().isPaused, false)
})

test('a command Dominus itself depends on is never paused, and that is asked once', async () => {
  const w = world()
  const old = w.run('make one')
  await w.pass(1000)
  const late = w.run('dominus restart')
  await w.pass(500)
  await w.pass(5000, [[old, 6], [late, 6]])
  w.s.isSafe = true
  w.s.used = 26 * GB
  await w.pass(1000)
  w.s.isSafe = false
  await w.pass(1000)
  assert.deepEqual([old().isPaused, late().isPaused], [false, false])
})

test('agents that can’t be moved are told to the user after a few tries, and the next that works takes the note away', async () => {
  const w = world()
  await w.pass(500)
  w.s.canMove = false
  for (let i = 0; i < 5; i++) await w.balancer.adopt()
  assert.deepEqual(w.s.told, ['notLimited'])
  w.s.canMove = true
  await w.balancer.adopt()
  assert.deepEqual(w.s.told, ['notLimited', null])
  w.s.isOn = false
  const before = w.s.adopted.length
  await w.balancer.adopt()
  assert.equal(w.s.adopted.length, before)
})

test('a command stopped for memory is heavy the next time', async () => {
  const w = world()
  for (let i = 0; i < 3; i++) {
    const b = w.run('make huge')
    await w.pass(500)
    b().memory = 0.9 * GB
    await w.pass(500)
    Object.assign(b(), { killed: 1, isEmpty: true })
    await w.pass(500)
  }
  assert.equal(w.ask('make huge', 'one'), true)
  assert.equal(Object.values(w.s.kept as object).length, 0)
  w.balancer.close()
  assert.ok(Object.values(w.s.kept as Record<string, number[]>).every(([heavy, , , memory]) => heavy > 2 && memory === 0.9 * GB))
})

test('a balancer that stopped looking holds nobody back', async () => {
  const w = world()
  await w.teach('make check', 13)
  w.run('make check')
  await w.pass(500)
  assert.equal(w.ask('make check'), false)
  w.s.now += 6000
  assert.equal(w.ask('make check'), true)
})

test('one command that can’t be read doesn’t stop the others', async () => {
  const w = world()
  const bad = w.run('make bad')
  await w.pass(500)
  const good = w.run('make good')
  await w.pass(500)
  Object.defineProperty(bad(), 'seconds', { get: () => { throw new Error('EIO') } })
  for (let i = 0; i < 8; i++) {
    good().seconds += 4
    await w.pass(500)
  }
  assert.equal(good().weight, Weight.Heavy)
})

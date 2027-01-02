import assert from 'node:assert/strict'
import { test } from 'node:test'
import { idleCheck, isAnythingAwaited } from './idle.ts'

function bench() {
  const world = { hasPlace: true, isUsed: false, isAwaited: false, isStopping: false }
  const said: string[] = []
  let now = 0
  let settled = Promise.withResolvers<void>()
  settled.resolve()
  const check = idleCheck({
    hasPlace: () => world.hasPlace,
    isUsed: () => world.isUsed,
    isAwaited: () => world.isAwaited,
    isStopping: () => world.isStopping,
    settled: () => settled.promise,
    replaced: () => void said.push('replaced'),
    stop: () => void said.push('stop'),
    now: () => now,
  }, { at: 0 })
  return {
    world,
    said,
    check,
    at: async (ms: number) => {
      now = ms
      await check()
      return said.length
    },
    busy: () => {
      settled = Promise.withResolvers<void>()
      return settled.resolve
    },
  }
}

test('dominusd stops a minute after anything last used it', async () => {
  const b = bench()
  assert.equal(await b.at(60_000), 0)
  b.world.isUsed = true
  await b.at(61_000)
  b.world.isUsed = false
  assert.equal(await b.at(121_000), 0)
  await b.at(121_001)
  assert.deepEqual(b.said, ['stop'])
})

test('it stays up while something waits for its time, such as a scheduled approval, and stops once that is done', async () => {
  const b = bench()
  b.world.isAwaited = true
  assert.equal(await b.at(3_600_000), 0)
  b.world.isAwaited = false
  await b.at(3_605_000)
  assert.deepEqual(b.said, ['stop'])
})

test('what is under way ends first, and a use meanwhile keeps it up', async () => {
  const b = bench()
  const end = b.busy()
  const first = b.at(70_000)
  await b.at(75_000)
  assert.deepEqual(b.said, [])
  b.world.isUsed = true
  end()
  await first
  assert.deepEqual(b.said, [])
})

test('it leaves when another has taken its place', async () => {
  const b = bench()
  b.world.hasPlace = false
  await b.at(1)
  assert.deepEqual(b.said, ['replaced'])
})

test('each thing that waits keeps it up: a scheduled approval, an outcome to save, an older watcher, a log watcher to resume, a speech model on its way, a start that asks for trust', () => {
  const starts = (isAuto: boolean) => [{ id: 'r', folder: '/x', brings: [], starts: [{ title: 'A', isAuto, at: 1 }] }]
  const awaited = ({ held = [] as ReturnType<typeof starts>, isUnsaved = false, isScheduled = false, isOld = false, isResuming = false, isInstalling = false }) =>
    isAnythingAwaited({ holds: { list: () => held }, engine: { hasUnsaved: () => isUnsaved, hasScheduled: () => isScheduled }, data: { hasOldWatchers: () => isOld }, isResuming: () => isResuming, isInstalling: () => isInstalling })
  assert.equal(awaited({}), false)
  assert.equal(awaited({ isScheduled: true }), true)
  assert.equal(awaited({ isUnsaved: true }), true)
  assert.equal(awaited({ isOld: true }), true)
  assert.equal(awaited({ isResuming: true }), true)
  assert.equal(awaited({ isInstalling: true }), true)
  assert.deepEqual([awaited({ held: starts(false) }), awaited({ held: starts(true) })], [true, false])
})

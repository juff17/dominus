import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'

const page = Object.assign(new EventTarget(), { visibilityState: 'visible' })
Object.assign(globalThis, { document: page })
const { catchUp, everySeen, onceSeen } = await import('./sight.ts')

const turn = (visibilityState: 'visible' | 'hidden') => {
  page.visibilityState = visibilityState
  page.dispatchEvent(new Event('visibilitychange'))
}
afterEach(() => turn('visible'))

test('work for the screen runs at once while the window can be seen, and once when it shows again', () => {
  const ran: string[] = []
  const draw = () => void ran.push('draw')
  onceSeen(draw)
  assert.deepEqual(ran, ['draw'])
  turn('hidden')
  for (let i = 0; i < 3; i++) onceSeen(draw)
  onceSeen(() => void ran.push('read'))
  assert.deepEqual(ran, ['draw'])
  turn('visible')
  assert.deepEqual(ran, ['draw', 'draw', 'read'])
  turn('hidden')
  turn('visible')
  assert.equal(ran.length, 3)
})

test('one that fails is reported, and the rest still catch up', t => {
  const told: unknown[] = []
  Object.assign(globalThis, { reportError: (err: unknown) => void told.push(err) })
  t.after(() => Reflect.deleteProperty(globalThis, 'reportError'))
  const broken = new Error('broken')
  let ran = 0
  turn('hidden')
  onceSeen(() => {
    throw broken
  })
  onceSeen(() => void ran++)
  catchUp()
  assert.deepEqual([told, ran], [[broken], 1])
})

test('a beat waits for the window and then runs once, unless what it is for has gone', t => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const ran = { stays: 0, goes: 0 }
  const stop = everySeen(() => void ran.stays++, 100)
  const leave = everySeen(() => void ran.goes++, 100)
  t.mock.timers.tick(200)
  assert.deepEqual(ran, { stays: 2, goes: 2 })
  turn('hidden')
  t.mock.timers.tick(1000)
  leave()
  assert.deepEqual(ran, { stays: 2, goes: 2 })
  turn('visible')
  assert.deepEqual(ran, { stays: 3, goes: 2 })
  t.mock.timers.tick(100)
  assert.deepEqual(ran, { stays: 4, goes: 2 })
  stop()
})

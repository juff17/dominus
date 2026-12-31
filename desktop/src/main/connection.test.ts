import assert from 'node:assert/strict'
import { type TestContext, test } from 'node:test'
import { DOWN_MS, MOST_DROPS, STEADY_MS, watchConnection } from './connection.ts'

function bench(t: TestContext) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const said: string[] = []
  const connection = watchConnection({ showDown: () => void said.push('down'), settled: () => void said.push('settled') })
  return { said, connection, pass: (ms: number) => t.mock.timers.tick(ms) }
}

test('a backend that stays away is said once, and one that is back within its time is not', t => {
  const b = bench(t)
  b.connection.up()
  b.connection.dropped()
  b.pass(DOWN_MS - 1)
  b.connection.dropped()
  assert.deepEqual(b.said, [])
  b.pass(1)
  assert.deepEqual(b.said, ['down'])
  b.connection.dropped()
  b.pass(DOWN_MS)
  assert.deepEqual(b.said.splice(1), ['down'], 'said again, should another banner have taken its place')
  b.connection.up()
  assert.equal(b.connection.isSteady(), true, 'the banner may go at once')
  b.connection.dropped()
  b.connection.up()
  b.pass(DOWN_MS)
  assert.deepEqual(b.said, ['down'])
})

test('one that crashes a little after each start is said to be down, and well again only once it stays', t => {
  const b = bench(t)
  for (let i = 0; i < MOST_DROPS; i++) {
    assert.deepEqual(b.said, [])
    b.connection.up()
    b.pass(6000)
    b.connection.dropped()
    b.pass(500)
  }
  assert.deepEqual(b.said, ['down'])
  b.connection.up()
  assert.equal(b.connection.isSteady(), false)
  b.pass(STEADY_MS)
  assert.deepEqual([b.said, b.connection.isSteady()], [['down', 'settled'], true])
})

test('drops far apart are no crash loop', t => {
  const b = bench(t)
  for (let i = 0; i <= MOST_DROPS; i++) {
    b.connection.up()
    b.pass(STEADY_MS)
    b.connection.dropped()
  }
  assert.equal(b.said.includes('down'), false)
})

test('a backend that says why it can’t work is not called down', t => {
  const b = bench(t)
  b.connection.dropped()
  b.connection.refused()
  b.pass(DOWN_MS)
  assert.deepEqual(b.said, [])
})

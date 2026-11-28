import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import type { FSWatcher } from 'node:fs'
import { test } from 'node:test'

import { watchFolder, watchName } from './tab.ts'

// A watch that fails `fails` times before it's made, and hands back its
// watchers so a test can fail one later.
function fakeWatch(fails = 0) {
  const made: (EventEmitter & { close: () => void; closed: boolean; tell: (name: string) => void })[] = []
  let tries = 0
  const watch = (_: string, fn: (event: string, name: string | null) => void): FSWatcher => {
    if (tries++ < fails) throw new Error('ENOENT')
    const w = Object.assign(new EventEmitter(), {
      closed: false,
      close() {
        w.closed = true
      },
      tell: (name: string) => fn('change', name),
    })
    made.push(w)
    return w as unknown as FSWatcher
  }
  return { watch, made }
}

const quiet = () => {
  const warned: string[] = []
  return { warned, log: { warn: (m: string) => void warned.push(m) } }
}

const tick = (ms: number) => new Promise(r => setTimeout(r, ms))

test('a watch that fails is logged, closed, made again, and tells fn to catch up', async () => {
  const { watch, made } = fakeWatch()
  const { warned, log } = quiet()
  const seen: string[] = []
  watchFolder('/f', n => seen.push(n), log, { watch, rewatchMs: 5 })
  made[0].tell('a.json')
  made[0].emit('error', new Error('EMFILE'))
  assert.equal(made[0].closed, true)
  await tick(20)
  assert.equal(made.length, 2)
  made[1].tell('b.json')
  assert.deepEqual(seen, ['a.json', '', 'b.json'])
  assert.deepEqual(warned, ['folder watch failed'])
})

test('making it again keeps trying until the folder is back, without logging each try', async () => {
  const { watch, made } = fakeWatch()
  const { warned, log } = quiet()
  let gone = false
  let tries = 0
  const seen: string[] = []
  watchFolder('/f', n => seen.push(n), log, {
    rewatchMs: 5,
    watch: (folder, fn) => {
      tries++
      if (gone) throw new Error('ENOENT')
      return watch(folder, fn)
    },
  })
  gone = true
  made[0].emit('error', new Error('gone'))
  await tick(40)
  assert.ok(tries >= 3, `tried ${tries} times`)
  assert.equal(made.length, 1)
  gone = false
  await tick(20)
  assert.equal(made.length, 2)
  assert.deepEqual(seen, [''])
  assert.deepEqual(warned, ['folder watch failed'])
})

test('a folder not there at first is logged and left', () => {
  const { watch, made } = fakeWatch(1)
  const { warned, log } = quiet()
  watchName('/f', 'tab-changed', () => {}, log)
  watchFolder('/f', () => {}, log, { watch })
  assert.equal(made.length, 0)
  assert.ok(warned.includes('not watching a folder'))
})

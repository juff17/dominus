import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Logger } from '../../core/log.ts'
import { bytesIn, secondsOf } from './audio.ts'
import type { Engine } from './engine-process.ts'
import { dictation } from './session.ts'

type Line = { message: string; fields: unknown }

function made({ hear = async (pcm: Uint8Array) => `${secondsOf(pcm.length)}s`, isOn = (): boolean => true } = {}) {
  const lines: Line[] = []
  const keep = (message: string, fields: unknown) => void lines.push({ message, fields })
  const log = { debug: keep, info: keep, warn: keep, error: keep, enabled: () => true } as unknown as Logger
  const heard: number[] = []
  const stops: string[] = []
  let up = false
  const engine: Engine = {
    warm: () => {
      up = true
    },
    hear: pcm => {
      heard.push(secondsOf(pcm.length))
      return hear(pcm)
    },
    stop: reason => {
      if (up) stops.push(reason)
      up = false
    },
    isUp: () => up,
    lastUsed: () => 0,
  }
  return { d: dictation({ engine, isOn, words: () => ['secret word=codeword'], log }), lines, heard, stops }
}

const audio = (secs: number, level = 100) => {
  const b = Buffer.alloc(bytesIn(secs))
  for (let i = 0; i < b.length; i += 2) b.writeInt16LE(level, i)
  return b
}
const turn = () => new Promise(r => setImmediate(r))

test('words come back while audio is still arriving', async () => {
  const { d } = made()
  const id = d.start()
  assert.deepEqual(d.add(id, audio(0.9)), { text: '', isLoud: false, isFull: false })
  await turn()
  assert.equal(d.add(id, audio(1.1))?.text, '', 'under a second is too little to guess from')
  await turn()
  assert.equal(d.add(id, audio(0.1))?.text, '2s')
  assert.equal((await d.finish(id))?.text, '2.1s')
})

test('long speech is heard in parts, so no part is over 20 seconds and none is lost', async () => {
  const { d, heard } = made()
  const id = d.start()
  for (let i = 0; i < 65; i++) {
    d.add(id, audio(1))
    await turn()
  }
  const text = (await d.finish(id))?.text ?? ''
  assert.ok(Math.max(...heard) <= 21, `longest ${Math.max(...heard)}`)
  const parts = text.split(' ').map(p => Number.parseFloat(p))
  assert.ok(parts.length >= 4 && parts.slice(0, -1).every(p => p <= 20), text)
  assert.ok(Math.abs(parts.reduce((n, p) => n + p, 0) - 65) < 0.01, `${text} adds up to the 65 seconds spoken`)
})

const NUMBERS = Array.from({ length: 60 }, (_, i) => `word${i}`)
const spoken = (from: number, to: number) => NUMBERS.slice(Math.ceil(from), Math.floor(to)).join(' ')

test('words on screen never go away while long speech is cut into parts', async () => {
  let start = 0
  const { d } = made({
    hear: async pcm => {
      const secs = secondsOf(pcm.length)
      const said = spoken(start, start + secs)
      if (secs < 20 && start + secs < fed) start += secs
      return said
    },
  })
  let fed = 0
  const id = d.start()
  let most = 0
  for (let i = 0; i < 45; i++) {
    fed++
    d.add(id, audio(1))
    const shown = d.add(id, audio(0))?.text.split(' ').filter(Boolean).length ?? 0
    assert.ok(shown >= most, `${most} words became ${shown} after ${fed} s`)
    most = shown
    // ast-grep-ignore: await-in-loop
    await turn()
  }
  assert.ok(most > 40)
})

test('a stretch the engine skips once stays on screen', async () => {
  const says = ['look at the settings page and', 'look at the', 'look at the settings page and save']
  const { d } = made({ hear: async () => says.shift() ?? '' })
  const id = d.start()
  const shown: (string | undefined)[] = []
  for (let i = 0; i < 4; i++) {
    shown.push(d.add(id, audio(1))?.text)
    // ast-grep-ignore: await-in-loop
    await turn()
  }
  assert.deepEqual(shown, ['', 'look at the settings page and', 'look at the settings page and', 'look at the settings page and save'])
})

test('words are replaced, and neither log nor fields hold the words', async () => {
  const { d, lines } = made({ hear: async () => 'the secret word' })
  const id = d.start()
  d.add(id, audio(1))
  assert.equal((await d.finish(id))?.text, 'the codeword')
  assert.doesNotMatch(JSON.stringify(lines), /secret word|codeword/)
})

test('a crash while transcribing fails this dictation, and the next one works', async () => {
  let isBroken = true
  const { d } = made({ hear: async () => (isBroken ? Promise.reject(new Error('gone')) : 'fine') })
  const first = d.start()
  d.add(first, audio(1))
  await assert.rejects(d.finish(first), /gone/)
  isBroken = false
  const second = d.start()
  d.add(second, audio(1))
  assert.equal((await d.finish(second))?.text, 'fine')
})

test('a cancelled, replaced or finished dictation takes no more audio', async () => {
  const { d } = made()
  const a = d.start()
  assert.equal(d.cancel(a), true)
  assert.equal(d.add(a, audio(1)), null)
  const b = d.start()
  const c = d.start()
  assert.equal(d.add(b, audio(1)), null)
  await d.finish(c)
  assert.equal(await d.finish(c), null)
})

test('too short a sound is never sent to the engine', async () => {
  const { d, heard } = made()
  const id = d.start()
  d.add(id, audio(0.1))
  assert.equal((await d.finish(id))?.text, '')
  assert.deepEqual(heard, [])
})

test('an overdriven mic is called loud', async () => {
  const { d } = made()
  const id = d.start()
  assert.equal(d.add(id, audio(2, 32_767))?.isLoud, true)
  const quiet = d.start()
  assert.equal(d.add(quiet, audio(2))?.isLoud, false)
})

test('turning dictation off ends it and stops the engine, and an idle engine stops', () => {
  let on = true
  const { d, stops } = made({ isOn: () => on })
  const id = d.start()
  d.sweep()
  assert.deepEqual(stops, [])
  on = false
  d.sweep()
  assert.deepEqual(stops, ['turned off'])
  assert.equal(d.add(id, audio(1)), null)
  on = true
  const left = d.start()
  d.sweep(Date.now() + 31_000)
  assert.equal(d.add(left, audio(1)), null)
  assert.deepEqual(stops, ['turned off', 'idle'])
})

test('past 15 minutes it says it is full, takes nothing more, and still finishes with the words so far', async () => {
  const { d, heard } = made({ hear: async () => 'word' })
  const id = d.start()
  assert.equal(d.add(id, audio(15 * 60 - 1))?.isFull, false)
  assert.equal(d.add(id, audio(2))?.isFull, true)
  assert.equal(d.add(id, audio(0.5))?.isFull, true, 'a smaller piece leaves no gap in the middle')
  const end = await d.finish(id)
  assert.deepEqual([end?.isFull, end?.text.startsWith('word')], [true, true])
  assert.ok(heard.every(s => s <= 21))
  const next = d.start()
  assert.equal(d.add(next, audio(1))?.isFull, false)
})

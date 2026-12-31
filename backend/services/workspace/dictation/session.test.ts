import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Logger } from '../../../core/log.ts'
import { bytesIn, secondsOf } from './audio.ts'
import type { Engine } from './engine-process.ts'
import { dictation } from './session.ts'
import { type Word, textOf } from './timed.ts'

type Line = { message: string; fields: unknown }
const said = (text: string, from = 0): Word[] => text.split(' ').filter(Boolean).map((w, i) => ({ text: w, from: from + i, to: from + i + 1 }))

function made({ hear = async (pcm: Uint8Array): Promise<Word[]> => [{ text: `${secondsOf(pcm.length)}s`, from: 0, to: secondsOf(pcm.length) }], isOn = (): boolean => true } = {}) {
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

function byHand() {
  const asked: ((words: Word[]) => void)[] = []
  const { d } = made({ hear: () => new Promise(resolve => void asked.push(resolve)) })
  const id = d.start()
  return {
    d,
    id,
    shown: () => d.add(id, audio(0))?.text,
    answer: async (words: Word[]) => {
      const resolve = asked.shift()
      assert.ok(resolve, 'the engine was asked')
      resolve(words)
      await turn()
    },
  }
}

const pausedAt11 = () => {
  const clip = audio(19.9, 5000)
  clip.fill(0, bytesIn(10.8), bytesIn(11.2))
  return clip
}
const LOGS = said('please check the logs then we can look at the error and fix it')

test('a cut keeps every word on screen until the rest is heard again, and doubles none of them', async () => {
  const { d, id, shown, answer } = byHand()
  d.add(id, pausedAt11())
  await answer(LOGS)
  d.add(id, audio(0.3))
  await turn()
  await answer([...LOGS.slice(0, 10), { text: 'and', from: 10, to: 10.9 }])
  assert.equal(shown(), 'please check the logs then we can look at the and and fix it')
  await answer(said('and fix it now'))
  assert.equal(shown(), 'please check the logs then we can look at the and and fix it now')
  assert.equal((await d.finish(id))?.text, 'please check the logs then we can look at the and and fix it now')
})

test('a stretch skipped when a part is heard for the last time is kept', async () => {
  const { d, id, shown, answer } = byHand()
  d.add(id, pausedAt11())
  await answer(LOGS)
  d.add(id, audio(0.3))
  await turn()
  await answer([...LOGS.slice(0, 3), ...LOGS.slice(8, 11)])
  assert.equal(shown(), textOf(LOGS))
})

test('a stretch skipped by the last hearing is still there at the end, with the words after it', async () => {
  const { d, id, answer } = byHand()
  d.add(id, audio(9))
  await answer(said('look at the settings page and tell me why'))
  d.add(id, audio(0.2))
  const end = d.finish(id)
  await turn()
  await answer([...said('look at the'), ...said('it fails', 9)])
  assert.equal((await end)?.text, 'look at the settings page and tell me why it fails')
})

test('words are replaced, and neither log nor fields hold the words', async () => {
  const { d, lines } = made({ hear: async () => said('the secret word') })
  const id = d.start()
  d.add(id, audio(1))
  assert.equal((await d.finish(id))?.text, 'the codeword')
  assert.doesNotMatch(JSON.stringify(lines), /secret word|codeword/)
})

test('a crash while transcribing fails this dictation, and the next one works', async () => {
  let isBroken = true
  const { d } = made({ hear: async () => (isBroken ? Promise.reject(new Error('gone')) : said('fine')) })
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
  const { d, heard } = made({ hear: async () => said('word') })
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

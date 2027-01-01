import { randomBytes } from 'node:crypto'
import type { Logger } from '../../../core/log.ts'
import { SAMPLE_RATE, bytesIn, clippedIn, quietestCut, secondsOf } from './audio.ts'
import type { Engine } from './engine-process.ts'
import { type Word, splitAt, textOf, withSkipped } from './timed.ts'
import { joined, replaceWords } from './words.ts'

export type Heard = { text: string; isLoud: boolean; isFull: boolean }
type Dictation = {
  start: () => string
  add: (id: string, pcm: Uint8Array) => Heard | null
  finish: (id: string) => Promise<Heard | null>
  cancel: (id: string) => boolean
  sweep: (now?: number) => void
}

const STEP = bytesIn(0.3)
const SEGMENT = bytesIn(20)
const CUT_FROM = bytesIn(10)
const CUT_TO = bytesIn(19)
const SHORTEST = bytesIn(0.2)
const PREVIEW_FROM = bytesIn(1)
const LONGEST = bytesIn(15 * 60)
const QUIET_MS = 30_000
const ENGINE_IDLE_MS = 5 * 60_000
const LOUD_SHARE = 0.02

type Session = { id: string; pending: Buffer; heard: number; kept: string; tail: Word[]; bytes: number; clipped: number; at: number; startedAt: number; running: Promise<void> | null; err: Error | null; isGone: boolean; isEnding: boolean; isFull: boolean }

type Options = { engine: Engine; isOn: () => boolean; words: () => readonly string[]; log: Logger }

export function dictation({ engine, isOn, words, log }: Options): Dictation {
  let session: Session | null = null

  const find = (id: string) => (session?.id === id ? session : null)
  const drop = (s: Session, reason: string) => {
    s.isGone = true
    s.pending = Buffer.alloc(0)
    if (session === s) session = null
    log.info('dictation dropped', { id: s.id, reason })
  }
  const heardBy = (s: Session): Heard => ({ text: replaceWords(joined(s.kept, textOf(s.tail)), words()), isLoud: s.bytes >= 2 * SAMPLE_RATE && s.clipped / (s.bytes / 2) > LOUD_SHARE, isFull: s.isFull })

  const work = async (s: Session, isLast: boolean) => {
    const [step, shortest] = isLast ? [1, SHORTEST] : [STEP, PREVIEW_FROM]
    while (!s.isGone) {
      if (s.pending.length > SEGMENT) {
        const cut = quietestCut(s.pending, CUT_FROM, CUT_TO)
        const now = await engine.hear(s.pending.subarray(0, cut))
        const [start, rest] = splitAt(s.tail, secondsOf(cut))
        s.kept = joined(s.kept, textOf(withSkipped(start, now)))
        s.pending = s.pending.subarray(cut)
        s.heard = 0
        s.tail = rest
      } else if (s.pending.length - s.heard >= step && s.pending.length >= shortest) {
        const size = s.pending.length
        s.tail = withSkipped(s.tail, await engine.hear(s.pending))
        s.heard = size
      } else return
    }
  }
  const hear = (s: Session, isLast: boolean): Promise<void> => {
    s.running ??= work(s, isLast)
      .catch((err: unknown) => {
        s.err ??= err instanceof Error ? err : new Error(String(err))
      })
      .finally(() => {
        s.running = null
      })
    return s.running
  }

  return {
    start: () => {
      if (session) drop(session, 'another started')
      const id = randomBytes(9).toString('base64url')
      session = { id, pending: Buffer.alloc(0), heard: 0, kept: '', tail: [], bytes: 0, clipped: 0, at: Date.now(), startedAt: Date.now(), running: null, err: null, isGone: false, isEnding: false, isFull: false }
      engine.warm()
      log.info('dictation started', { id })
      return id
    },
    add: (id, pcm) => {
      const s = find(id)
      if (!s || s.isEnding) return null
      if (s.err) {
        drop(s, 'engine failed')
        throw s.err
      }
      s.at = Date.now()
      if (!s.isFull && s.bytes + pcm.length > LONGEST) {
        s.isFull = true
        log.info('dictation full', { id, secs: Math.round(secondsOf(s.bytes)) })
      }
      if (!s.isFull) {
        s.pending = Buffer.concat([s.pending, pcm])
        s.bytes += pcm.length
        s.clipped += clippedIn(pcm)
      }
      void hear(s, false)
      return heardBy(s)
    },
    finish: async id => {
      const s = find(id)
      if (!s || s.isEnding) return null
      s.isEnding = true
      const t0 = performance.now()
      while (s.running) await s.running
      if (!s.err) await hear(s, true)
      if (s.isGone) return null
      if (session === s) session = null
      if (s.err) {
        log.error('dictation failed', { id, err: s.err, secs: Math.round(secondsOf(s.bytes)) })
        throw s.err
      }
      const heard = heardBy(s)
      log.info('dictation finished', { id, secs: Math.round(secondsOf(s.bytes)), chars: heard.text.length, ms: Math.round(performance.now() - t0), loud: heard.isLoud })
      return heard
    },
    cancel: id => {
      const s = find(id)
      if (s) drop(s, 'cancelled')
      return s !== null
    },
    sweep: (now = Date.now()) => {
      if (session && !session.isEnding && Math.abs(now - session.at) > QUIET_MS) drop(session, 'no audio')
      if (!isOn()) {
        if (session) drop(session, 'turned off')
        engine.stop('turned off')
      } else if (!session && engine.isUp() && Math.abs(now - engine.lastUsed()) > ENGINE_IDLE_MS) engine.stop('idle')
    },
  }
}

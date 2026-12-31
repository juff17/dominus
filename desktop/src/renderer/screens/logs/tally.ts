import { useEffect, useRef, useState } from 'preact/hooks'
import type { LogSpan } from '../../../../../backend/services/workspace/hub/layout.ts'
import { call, messageOf } from '../../api.ts'
import type { LogLine } from './model.ts'
import type { Stream } from './stream.ts'
import { type Count, SPAN_MS, Tally } from './tally-model.ts'

const KEPT = 12
const ASKED = 5000
const RETRY_MS = 60_000
const SLOWEST_MS = 5000
const TICKS = 60
const tallies = new Map<string, Tally>()

function tallyOf(place: string): Tally {
  const t = tallies.get(place) ?? new Tally()
  tallies.delete(place)
  tallies.set(place, t)
  for (const key of tallies.keys()) {
    if (tallies.size <= KEPT) break
    tallies.delete(key)
  }
  return t
}

type Found = { lines: LogLine[]; total: number; isCut: boolean; why: string | null }
export type Tallied = Count & { isCounting: boolean; failed: string }

export function useTally(place: string, s: Stream, span: LogSpan): Tallied {
  const ms = SPAN_MS[span]
  const tally = useRef<Tally | null>(null)
  tally.current ??= tallyOf(place)
  const t = tally.current
  const [n, tick] = useState(0)
  const [failed, setFailed] = useState('')
  const isBegun = useRef(false)
  const wasDown = useRef(false)
  const isReading = useRef(false)
  const retryAt = useRef(0)
  const isGone = useRef(false)
  const isReady = !s.isLoading && !s.problem

  useEffect(() => {
    if (s.isLoading) return
    if (s.problem) {
      wasDown.current = true
      return
    }
    if (!isBegun.current) t.begin(s.lines)
    else t.add(s.lines)
    if (isBegun.current && wasDown.current) t.gap()
    isBegun.current = true
    wasDown.current = false
    tick(x => x + 1)
  }, [s.lines, s.isLoading, s.problem])

  useEffect(() => {
    retryAt.current = 0
    const id = setInterval(() => tick(x => x + 1), Math.min(SLOWEST_MS, ms / TICKS))
    return () => clearInterval(id)
  }, [ms])

  useEffect(() => {
    isGone.current = false
    return () => {
      isGone.current = true
    }
  }, [])

  useEffect(() => {
    const now = Date.now()
    if (!isReady || !isBegun.current || isReading.current || now < retryAt.current || !t.needs(now - ms)) return
    isReading.current = true
    const from = now - ms
    void call<Found>('GET', `/v1/logs/search?${new URLSearchParams({ place, levels: 'error,warn', from: String(from), limit: String(ASKED) })}`).then(r => {
      isReading.current = false
      const isOk = r.status === 200
      if (isOk) t.read(from, now, r.body.lines, r.body.isCut ? (r.body.why ?? 'Not every line could be read') : r.body.total > r.body.lines.length ? `Only the newest ${ASKED.toLocaleString('en-US')} lines are counted` : null)
      if (isGone.current) return
      retryAt.current = isOk ? 0 : Date.now() + RETRY_MS
      setFailed(isOk ? '' : messageOf(r).message)
      tick(x => x + 1)
    })
  }, [n, isReady, ms])

  const start = Date.now() - ms
  const isShy = t.needs(start)
  return { ...t.count(start), isCounting: isShy && !failed, failed: isShy ? failed : '' }
}

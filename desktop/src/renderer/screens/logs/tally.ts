import { useEffect, useRef, useState } from 'preact/hooks'
import type { LogSpan } from '../../../../../backend/services/workspace/hub/layout.ts'
import { messageOf } from '../../api.ts'
import { send } from '../../endpoints.ts'
import { everySeen } from '../../sight.ts'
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
    return everySeen(() => tick(x => x + 1), Math.min(SLOWEST_MS, ms / TICKS))
  }, [ms])

  useEffect(() => {
    isGone.current = false
    return () => {
      isGone.current = true
    }
  }, [])

  useEffect(() => {
    const now = Date.now()
    if (!isReady || !isBegun.current || isReading.current || performance.now() < retryAt.current || !t.needs(now - ms)) return
    isReading.current = true
    const from = now - ms
    void send('GET /v1/logs/search', { place: [place], levels: 'error,warn', from: String(from), limit: ASKED }).then(r => {
      isReading.current = false
      const isOk = r.status === 200
      if (isOk) t.read(from, now, r.body.lines, r.body.isCut ? (r.body.why ?? 'Not every line could be read') : r.body.total > r.body.lines.length ? `Only the newest ${ASKED.toLocaleString('en-US')} lines are counted` : null)
      if (isGone.current) return
      retryAt.current = isOk ? 0 : performance.now() + RETRY_MS
      setFailed(isOk ? '' : messageOf(r).message)
      tick(x => x + 1)
    })
  }, [n, isReady, ms])

  const start = Date.now() - ms
  const isShy = t.needs(start)
  return { ...t.count(start), isCounting: isShy && !failed, failed: isShy ? failed : '' }
}

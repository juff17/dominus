import { useEffect, useRef, useState } from 'preact/hooks'
import type { Status } from '../../../../../backend/services/logs/types.ts'
import { D, messageOf, say, useLiveNow } from '../../api.ts'
import { useRetry } from '../../effects.ts'
import { send } from '../../endpoints.ts'
import { onceSeen } from '../../sight.ts'
import { type LogLine, isReadable, merged, placeOf } from './model.ts'

const KEPT = 5000
const KEPT_PAUSED = 12_000
const EARLIER = 500
const MOST_UNDRAWN = KEPT / 2
const PAGE = Math.random().toString(36).slice(2, 8)
let next = 0

export const TimeMode = { Live: 'live', Range: 'range', Previous: 'previous' } as const
export type TimeMode = (typeof TimeMode)[keyof typeof TimeMode]
export type PaneTime = { mode: typeof TimeMode.Live } | { mode: typeof TimeMode.Range; from: number; to: number | null } | { mode: typeof TimeMode.Previous }
type Loaded = { lines: LogLine[]; status: Status | null; problem: string | null; isLoading: boolean; isCut: string | null; hasAll: boolean; isRefused: boolean; version: number }
export const RECONNECTING = 'Reconnecting to dominusd…'
const EMPTY: Loaded = { lines: [], status: null, problem: null, isLoading: false, isCut: null, hasAll: false, isRefused: false, version: 0 }

export type Stream = Loaded & { loadEarlier: () => Promise<void>; isEarlier: boolean; again: (() => void) | null }

export function useStream(path: readonly string[], time: PaneTime, isPaused: boolean, keep: ReadonlySet<string> = new Set()): Stream {
  const place = isReadable(path) ? placeOf(path) : ''
  const [, tick] = useState(0)
  const live = useRef<Loaded>(EMPTY)
  const fixed = useRef<Loaded | null>(null)
  const paused = useRef(isPaused)
  paused.current = isPaused
  const kept = useRef(keep)
  kept.current = keep
  const [isEarlier, setEarlier] = useState(false)
  const bump = () => tick(n => n + 1)
  const turn = useRef(0)
  const extra = useRef(0)
  const most = () => (paused.current ? KEPT_PAUSED + extra.current : KEPT)
  const withLines = (lines: readonly LogLine[]): Pick<Loaded, 'lines' | 'hasAll'> => {
    const had = live.current
    if (!paused.current) extra.current = 0
    const all = merged(had.lines, lines, most(), kept.current)
    const oldest = had.lines[0]
    return { lines: all, hasAll: had.hasAll && all.length < most() && (!oldest || (all[0]?.at ?? 0) <= oldest.at) }
  }

  useEffect(() => {
    live.current = { ...EMPTY, isLoading: place !== '' }
    turn.current++
    extra.current = 0
    setEarlier(false)
    bump()
    if (!place) return
    const id = `l${PAGE}-${++next}`
    const set = (o: Partial<Loaded>, draw = bump) => {
      live.current = { ...live.current, ...o, version: live.current.version + 1 }
      draw()
    }
    let undrawn = 0
    const drawLines = () => {
      undrawn = 0
      bump()
    }
    const hearLines = (lines: readonly LogLine[]) => {
      undrawn += lines.length
      set(withLines(lines), undrawn < MOST_UNDRAWN ? () => onceSeen(drawLines) : drawLines)
    }
    const off = D().logs.onEvent((from, e) => {
      if (from !== id) return
      const d = e.data as { lines?: LogLine[]; status?: Status; problem?: string | null; isSettled?: boolean; isUp?: boolean; err?: string }
      if (e.type === 'open') set({ ...withLines(d.lines ?? []), status: d.status ?? live.current.status, problem: d.problem ?? null, isLoading: !d.isSettled })
      else if (e.type === 'settled') set({ isLoading: false })
      else if (e.type === 'lines') hearLines(d.lines ?? [])
      else if (e.type === 'status') set({ status: d.status ?? null })
      else if (e.type === 'problem') set({ problem: d.problem ?? null, isLoading: false })
      else if (e.type === 'connection' && !d.isUp) {
        const code = Number((e.data as { status?: number }).status ?? 0)
        const isRefused = code >= 400 && code < 500
        set({ problem: isRefused ? (d.err ?? 'Dominus refused this place') : RECONNECTING, isLoading: false, isRefused })
        if (isRefused) D().logs.close(id)
      }
    })
    D().logs.open(id, place)
    return () => {
      off()
      D().logs.close(id)
    }
  }, [place])

  const timeKey = JSON.stringify(time)
  const [tries, setTries] = useState(0)
  const again = () => setTries(n => n + 1)
  useEffect(() => {
    fixed.current = null
    if (time.mode === TimeMode.Live || !place) return bump()
    let isGone = false
    fixed.current = { ...EMPTY, isLoading: true }
    bump()
    const q = { place: [place], limit: KEPT, ...(time.mode === TimeMode.Previous ? { previous: true } : { from: String(time.from), to: time.to ? String(time.to) : undefined }) }
    void send('GET /v1/logs/search', q).then(r => {
      if (isGone) return
      fixed.current = r.status === 200 ? { ...EMPTY, lines: r.body.lines, isCut: r.body.isCut ? r.body.why : r.body.total > r.body.lines.length ? `The newest ${r.body.lines.length.toLocaleString('en-US')} of ${r.body.total.toLocaleString('en-US')} lines` : null, hasAll: true, version: 1 } : { ...EMPTY, problem: messageOf(r).message, version: 1 }
      bump()
    })
    return () => {
      isGone = true
    }
  }, [place, timeKey, tries])

  const loadEarlier = async () => {
    const first = live.current.lines.find(l => !kept.current.has(l.ref)) ?? live.current.lines[0]
    if (isEarlier || !first || time.mode !== TimeMode.Live) return
    setEarlier(true)
    const mine = turn.current
    const r = await send('GET /v1/logs/search', { place: [place], before: String(first.at), limit: EARLIER })
    if (mine !== turn.current) return
    setEarlier(false)
    if (r.status !== 200) return say({ isOk: false, message: messageOf(r).message })
    extra.current += r.body.lines.length
    live.current = { ...live.current, lines: merged(live.current.lines, r.body.lines, KEPT_PAUSED + extra.current), hasAll: r.body.lines.length < EARLIER && !r.body.isCut, version: live.current.version + 1 }
    bump()
  }

  const shown = time.mode === TimeMode.Live ? live.current : { ...(fixed.current ?? EMPTY), status: live.current.status }
  const hasFailed = time.mode !== TimeMode.Live && shown.problem !== null
  useRetry(
    useLiveNow(now => now.isUp),
    hasFailed,
    again,
  )
  return { ...shown, loadEarlier, isEarlier, again: hasFailed ? again : null }
}

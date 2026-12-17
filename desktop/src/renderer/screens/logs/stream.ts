import { useEffect, useRef, useState } from 'preact/hooks'
import type { Status } from '../../../../../backend/services/logs/types.ts'
import { D, call, messageOf } from '../../api.ts'
import { type LogLine, isReadable, merged, placeOf } from './model.ts'

const KEPT = 5000
const KEPT_PAUSED = 12_000
const EARLIER = 500
const PAGE = Math.random().toString(36).slice(2, 8)
let next = 0

export type PaneTime = { mode: 'live' } | { mode: 'range'; from: number; to: number | null } | { mode: 'previous' }
export type Loaded = { lines: LogLine[]; status: Status | null; problem: string | null; isLoading: boolean; isCut: string | null; hasAll: boolean; version: number }
type Found = { lines: LogLine[]; total: number; isCut: boolean; why: string | null; reach: number | null }
const EMPTY: Loaded = { lines: [], status: null, problem: null, isLoading: false, isCut: null, hasAll: false, version: 0 }

export type Stream = Loaded & { loadEarlier: () => Promise<void>; isEarlier: boolean }

export function useStream(path: readonly string[], time: PaneTime, isPaused: boolean): Stream {
  const place = isReadable(path) ? placeOf(path) : ''
  const [, tick] = useState(0)
  const live = useRef<Loaded>(EMPTY)
  const fixed = useRef<Loaded | null>(null)
  const paused = useRef(isPaused)
  paused.current = isPaused
  const [isEarlier, setEarlier] = useState(false)
  const bump = () => tick(n => n + 1)

  useEffect(() => {
    live.current = { ...EMPTY, isLoading: place !== '' }
    bump()
    if (!place) return
    const id = `l${PAGE}-${++next}`
    const set = (o: Partial<Loaded>) => {
      live.current = { ...live.current, ...o, version: live.current.version + 1 }
      bump()
    }
    const most = () => (paused.current ? KEPT_PAUSED : KEPT)
    const off = D().logs.onEvent((from, e) => {
      if (from !== id) return
      const d = e.data as { lines?: LogLine[]; status?: Status; problem?: string | null; isSettled?: boolean; isUp?: boolean }
      if (e.type === 'open') set({ lines: merged(live.current.lines, d.lines ?? [], most()), status: d.status ?? live.current.status, problem: d.problem ?? null, isLoading: !d.isSettled })
      else if (e.type === 'settled') set({ isLoading: false })
      else if (e.type === 'lines') set({ lines: merged(live.current.lines, d.lines ?? [], most()) })
      else if (e.type === 'status') set({ status: d.status ?? null })
      else if (e.type === 'problem') set({ problem: d.problem ?? null, isLoading: false })
    })
    D().logs.open(id, place)
    return () => {
      off()
      D().logs.close(id)
    }
  }, [place])

  const timeKey = JSON.stringify(time)
  useEffect(() => {
    fixed.current = null
    if (time.mode === 'live' || !place) return bump()
    let isGone = false
    fixed.current = { ...EMPTY, isLoading: true }
    bump()
    const q = new URLSearchParams({ place, limit: String(KEPT), ...(time.mode === 'previous' ? { previous: 'true' } : { from: String(time.from), ...(time.to ? { to: String(time.to) } : {}) }) })
    void call<Found>('GET', `/v1/logs/search?${q}`).then(r => {
      if (isGone) return
      fixed.current = r.status === 200 ? { ...EMPTY, lines: r.body.lines, isCut: r.body.isCut ? r.body.why : r.body.total > r.body.lines.length ? `The newest ${r.body.lines.length.toLocaleString('en-US')} of ${r.body.total.toLocaleString('en-US')} lines` : null, hasAll: true, version: 1 } : { ...EMPTY, problem: messageOf(r).message, version: 1 }
      bump()
    })
    return () => {
      isGone = true
    }
  }, [place, timeKey])

  const loadEarlier = async () => {
    const first = live.current.lines[0]
    if (isEarlier || !first || time.mode !== 'live') return
    setEarlier(true)
    const r = await call<Found>('GET', `/v1/logs/search?${new URLSearchParams({ place, before: String(first.at), limit: String(EARLIER) })}`)
    setEarlier(false)
    if (r.status !== 200) {
      live.current = { ...live.current, problem: messageOf(r).message }
      return bump()
    }
    live.current = { ...live.current, lines: merged(live.current.lines, r.body.lines, KEPT_PAUSED), hasAll: r.body.lines.length < EARLIER && !r.body.isCut, version: live.current.version + 1 }
    bump()
  }

  const shown = time.mode === 'live' ? live.current : { ...(fixed.current ?? EMPTY), status: live.current.status }
  return { ...shown, loadEarlier, isEarlier }
}

import { parseJson } from '../../../../../backend/core/parse.ts'
import { PopKind } from '../../../main/popaddress.ts'
import { type Route, Screen, go, popped, say } from '../../api.ts'
import { changes } from '../../effects.ts'
import { type Level, type LogLine, RowKind } from './model.ts'
import type { PaneTime } from './stream.ts'

export type Looks = { isWrapped: boolean; hasMs: boolean; hasColor: boolean; hasEvents: boolean }
export type LiveState = { paths: string[][]; isSplit: boolean; query: string; off: Level[]; time: PaneTime; looks: Looks; isChatOpen: boolean; target: string | null; targetAt: number }

const KEY = 'dominus.logs.live'
const FRESH: LiveState = { paths: [[]], isSplit: false, query: '', off: [], time: { mode: 'live' }, looks: { isWrapped: true, hasMs: false, hasColor: true, hasEvents: true }, isChatOpen: false, target: null, targetAt: 0 }

const isPath = (v: unknown): v is string[] => Array.isArray(v) && v.every(x => typeof x === 'string')
function saved(): LiveState {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<LiveState>
    const paths = Array.isArray(v.paths) && v.paths.length && v.paths.length <= 2 && v.paths.every(isPath) ? v.paths : FRESH.paths
    return { ...FRESH, paths, isSplit: v.isSplit === true && paths.length === 2, looks: { ...FRESH.looks, ...v.looks }, isChatOpen: v.isChatOpen === true }
  } catch (err) {
    queueMicrotask(() => say({ isOk: false, message: `Couldn’t read your saved Logs view, so it starts fresh: ${err instanceof Error ? err.message : String(err)}` }))
    return FRESH
  }
}

let state: LiveState | null = null
const stateChanges = changes()
export const liveNow = (): LiveState => {
  state ??= saved()
  return state
}

export function setLive(o: Partial<LiveState>): void {
  state = { ...liveNow(), ...o }
  const { paths, isSplit, looks, isChatOpen } = state
  if (!popped) localStorage.setItem(KEY, JSON.stringify({ paths, isSplit, looks, isChatOpen }))
  stateChanges.tell()
}

export function useLiveState(): LiveState {
  stateChanges.useChanges()
  return liveNow()
}

const AROUND_MS = 2 * 60_000
const SOON_MS = 10 * 60_000
export const around = (at: number): PaneTime => ({ mode: 'range', from: at - AROUND_MS, to: at + AROUND_MS })
type Spot = Pick<LogLine, 'kind' | 'at' | 'ref'>
function showLine(line: Spot, path: string[]): void {
  const isEvent = line.kind === RowKind.Event
  const isRecent = Date.now() - line.at < SOON_MS && (!isEvent || liveNow().looks.hasEvents)
  setLive({ paths: [path], isSplit: false, query: '', off: [], time: isRecent ? { mode: 'live' } : around(line.at), target: isEvent && !isRecent ? null : line.ref, targetAt: line.at })
}

const show = (path: string[], line?: Spot): void => (line ? showLine(line, path) : setLive({ paths: [path], isSplit: false, query: '', off: [], time: { mode: 'live' }, target: null }))

const REF = /^\w{1,40}$/
const MOST_PARTS = 6
const isSpot = (v: unknown): v is Spot => {
  const { kind, at, ref } = (v ?? {}) as Partial<Record<keyof Spot, unknown>>
  return (kind === RowKind.Line || kind === RowKind.Event) && typeof at === 'number' && Number.isFinite(at) && typeof ref === 'string' && REF.test(ref)
}

export function showSent({ screen, tab, id }: Pick<Route, 'screen' | 'tab' | 'id'>): void {
  if (screen !== Screen.Logs || tab !== 'live' || !id) return
  const sent = parseJson(id)
  if (!sent.ok || !Array.isArray(sent.value)) return
  const [path, line] = sent.value as unknown[]
  if (!isPath(path) || !path.length || path.length > MOST_PARTS) return
  show(path, isSpot(line) ? line : undefined)
}

const isLogsHere = !popped || (popped.kind === PopKind.Page && popped.page === Screen.Logs)
export function openLogs(path: string[], line?: Spot): void {
  if (isLogsHere) show(path, line)
  const id = isLogsHere ? undefined : JSON.stringify([path, line && { kind: line.kind, at: line.at, ref: line.ref }])
  void go({ screen: Screen.Logs, tab: 'live', id })
}

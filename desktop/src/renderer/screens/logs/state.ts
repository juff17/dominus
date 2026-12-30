import { popped, say } from '../../api.ts'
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
const now = (): LiveState => {
  state ??= saved()
  return state
}

export function setLive(o: Partial<LiveState>): void {
  state = { ...now(), ...o }
  const { paths, isSplit, looks, isChatOpen } = state
  if (!popped) localStorage.setItem(KEY, JSON.stringify({ paths, isSplit, looks, isChatOpen }))
  stateChanges.tell()
}

export function useLiveState(): LiveState {
  stateChanges.useChanges()
  return now()
}

const AROUND_MS = 2 * 60_000
const SOON_MS = 10 * 60_000
export const around = (at: number): PaneTime => ({ mode: 'range', from: at - AROUND_MS, to: at + AROUND_MS })
export function showLine(line: LogLine, path: string[]): void {
  const isEvent = line.kind === RowKind.Event
  const isRecent = Date.now() - line.at < SOON_MS && (!isEvent || now().looks.hasEvents)
  setLive({ paths: [path], isSplit: false, query: '', off: [], time: isRecent ? { mode: 'live' } : around(line.at), target: isEvent && !isRecent ? null : line.ref, targetAt: line.at })
}

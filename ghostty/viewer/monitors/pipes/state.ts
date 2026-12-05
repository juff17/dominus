// The Pipelines view's state and keys; state.ts hands it the keys while
// Pipelines is the view.

import { t } from '../../../core/text.ts'
import { editField, pasteField } from '../../../tui/line.ts'
import { type PipeItem, type PipeView, pipeItems } from './rows.ts'
import { type Gate, type Pipe, type PipeHost, gateKey, gateSig, parsePipeTarget, pipeKey } from '../../../services/monitors/pipelines.ts'
import type { Tone } from '../../shared/note.ts'
import { oneLine } from '../../../core/plain.ts'

// The + watch field.
export type WatchField = { text: string; at?: number; typing: boolean }

export type PipesState = {
  hosts: PipeHost[]
  refreshing: boolean
  sel: string | null
  scroll: number
  // Pipelines whose gates ↵ hid.
  closed: Set<string>
  // gateKey → gateSig when skipped.
  skipped: Record<string, string>
  dismissed: Set<string>
  undo: string | null
  // 0 keeps a finished pipeline until a newer run replaces it.
  keepMs: number
  fromPrs: boolean
  watch: WatchField
  // Gates asked to run, by gateKey, until dominusd answers: a second y
  // meanwhile would play it twice, and the second's refusal read as failed.
  running: Set<string>
}

export type PipeAct =
  | { do: 'gate'; pipe: Pipe; gate: Gate }
  | { do: 'watchPipe'; target: string }
  | { do: 'fromPrs'; on: boolean }
  | { do: 'skipGate'; pipe: Pipe; gate: Gate }
  | { do: 'dismissPipe'; key: string; on: boolean }
  | { do: 'refreshPipes' }
  | { do: 'browse'; url: string }
  | null

export type Say = (text: string, tone: Tone) => void

export const startPipes = (fromPrs = true, keepMs = 0): PipesState => ({
  hosts: [],
  refreshing: false,
  sel: null,
  scroll: 0,
  closed: new Set(),
  skipped: {},
  dismissed: new Set(),
  running: new Set(),
  undo: null,
  keepMs,
  fromPrs,
  watch: { text: '', typing: false },
})

export const pipeView = (p: PipesState, now = Date.now(), query = ''): PipeView => ({
  fromPrs: p.fromPrs,
  closed: p.closed,
  skipped: p.skipped,
  dismissed: p.dismissed,
  keepMs: p.keepMs,
  now,
  query,
})

export const itemsOf = (p: PipesState, watched: ReadonlySet<string>, query = ''): PipeItem[] => pipeItems(p.hosts, pipeView(p, Date.now(), query), watched)

type Pick = Exclude<PipeItem, { kind: 'group' }>
const picks = (items: readonly PipeItem[]): Pick[] => items.filter((i): i is Pick => i.kind !== 'group')

// The row the cursor was on left the list (a newer run took its place), not
// only the filter: the first row the cursor falls back to isn't what the key
// was meant for. Said once: the cursor is then on the row drawn, which the
// next press acts on.
function moved(p: PipesState, watched: ReadonlySet<string>, it: Pick | null, say: Say): boolean {
  if (p.sel === null || picks(itemsOf(p, watched)).some(i => i.key === p.sel)) return false
  p.sel = it?.key ?? null
  say(t('monitors.pipes.notes.moved'), 'warn')
  return true
}

export function selectedItem(p: PipesState, items: readonly PipeItem[]): Pick | null {
  const list = picks(items)
  return list.find(i => i.key === p.sel) ?? list[0] ?? null
}

export function movePipes(p: PipesState, items: readonly PipeItem[], n: number): void {
  const list = picks(items)
  if (!list.length) return
  const at = Math.max(0, list.findIndex(i => i.key === p.sel))
  p.sel = list[Math.max(0, Math.min(list.length - 1, at + n))].key
}

export const watchTarget = (pipe: Pipe): string => pipe.url || `${pipe.host}/${pipe.project}@${pipe.ref}`

// Hidden until the gate changes (gateSig).
function skip(p: PipesState, items: readonly PipeItem[], it: Extract<PipeItem, { kind: 'gate' }>, say: Say): PipeAct {
  const list = picks(items)
  const at = list.findIndex(i => i.key === it.key)
  p.skipped[gateKey(it.pipe, it.gate)] = gateSig(it.gate)
  p.sel = list[at + 1]?.key ?? it.pipeKey
  say(t('monitors.pipes.notes.skipped', { job: it.gate.name }), 'sub')
  return { do: 'skipGate', pipe: it.pipe, gate: it.gate }
}

// Hidden until a newer run replaces it, as the key is per run.
function dismiss(p: PipesState, items: readonly PipeItem[], it: Pick, say: Say): PipeAct {
  const key = it.kind === 'gate' ? it.pipeKey : it.key
  const rows = picks(items).filter(i => i.kind === 'pipe')
  const at = rows.findIndex(i => i.key === key)
  p.dismissed.add(key)
  p.undo = key
  p.sel = (rows[at + 1] ?? rows[at - 1])?.key ?? null
  say(t('monitors.pipes.notes.dismissed', { project: it.pipe.project.split('/').pop() ?? it.pipe.project, ref: it.pipe.ref }), 'sub')
  return { do: 'dismissPipe', key, on: true }
}

function undismiss(p: PipesState, say: Say): PipeAct {
  const key = p.undo
  if (!key || !p.dismissed.delete(key)) {
    say(t('monitors.pipes.notes.nothingToUndo'), 'sub')
    return null
  }
  p.sel = key
  p.undo = null
  say(t('monitors.pipes.notes.undismissed'), 'sub')
  return { do: 'dismissPipe', key, on: false }
}

function togglePanel(p: PipesState, it: Pick): void {
  const key = it.kind === 'gate' ? it.pipeKey : it.key
  if (!it.pipe.gates.length) return
  if (p.closed.delete(key)) return
  p.closed.add(key)
  p.sel = key
}

function watchKey(p: PipesState, key: string, say: Say): PipeAct {
  const w = p.watch
  if (key === '\x1b') {
    w.typing = false
    return null
  }
  if (key !== '\r') {
    editField(w, 'text', key)
    return null
  }
  const target = w.text.trim()
  if (!parsePipeTarget(target)) {
    say(t('monitors.pipes.notes.notATarget'), 'warn')
    return null
  }
  p.watch = { text: '', typing: false }
  return { do: 'watchPipe', target }
}

export function pastePipes(p: PipesState, text: string): void {
  if (!p.watch.typing) return
  pasteField(p.watch, 'text', oneLine(text).trim())
}

export function pipesKey(p: PipesState, key: string, watched: ReadonlySet<string>, say: Say, query = ''): PipeAct {
  if (p.watch.typing) return watchKey(p, key, say)
  const items = itemsOf(p, watched, query)
  const it = selectedItem(p, items)
  switch (key) {
    case 'y':
      if (it?.kind === 'gate') {
        const k = gateKey(it.pipe, it.gate)
        if (p.running.has(k)) {
          say(t('monitors.pipes.notes.alreadyRunning', { job: it.gate.name }), 'sub')
          return null
        }
        p.running.add(k)
        return { do: 'gate', pipe: it.pipe, gate: it.gate }
      }
      say(t('monitors.pipes.notes.onPrompt'), 'sub')
      return null
    case 'n':
      if (it?.kind === 'gate') return skip(p, items, it, say)
      say(t('monitors.pipes.notes.onPrompt'), 'sub')
      return null
    case 'x':
      if (moved(p, watched, it, say)) return null
      return it ? dismiss(p, items, it, say) : null
    case 'u':
      return undismiss(p, say)
    case 'm':
      if (moved(p, watched, it, say)) return null
      return it ? { do: 'watchPipe', target: watchTarget(it.pipe) } : null
    case 'o': {
      const url = it?.kind === 'gate' ? it.gate.url || it.pipe.url : it?.pipe.url
      if (url) return { do: 'browse', url }
      say(t('monitors.notes.noLink'), 'sub')
      return null
    }
    case '\r':
      if (it) togglePanel(p, it)
      return null
    case '+':
      p.watch.typing = true
      return null
    case 'P':
      p.fromPrs = !p.fromPrs
      return { do: 'fromPrs', on: p.fromPrs }
    case 'r':
      return { do: 'refreshPipes' }
  }
  return null
}


export { pipeKey }

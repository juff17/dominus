import { closeSync, constants, lstatSync, lutimesSync, mkdirSync, openSync, readdirSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, extname, join } from 'node:path'
import { errCode, logger, warnOnce } from '../../../core/log.ts'
import { decodePart } from '../../../core/parse.ts'

const log = logger('dominusd')

export const panesDir = (env: NodeJS.ProcessEnv = process.env): string => `${env.XDG_CACHE_HOME || `${homedir()}/.cache`}/claude-diagram-pane/panes`

type Image = { width: number; height: number }
export type Diagram = Image & { title: string; file: string }
export const DiagramKind = { Mermaid: 'mermaid', Svg: 'svg' } as const
export type DiagramKind = (typeof DiagramKind)[keyof typeof DiagramKind]
export type DiagramSource = { kind: DiagramKind; source: string }
export type PaneState = { diagrams: Diagram[]; current?: number; [more: string]: unknown }

export const paneFile = (panes: string, socket: string, pane: string): string => `${panes}/${socket}-${pane.replace('%', '')}.json`

export const jobFile = (panes: string, job: string): string => `${panes}/job-${job}.json`

export const isEndedFile = (name: string): boolean => /^ended-.+\.json$/.test(name)

const isDiagram = (d: unknown): d is Diagram =>
  typeof d === 'object' &&
  d !== null &&
  'title' in d &&
  typeof d.title === 'string' &&
  'file' in d &&
  typeof d.file === 'string' &&
  'width' in d &&
  typeof d.width === 'number' &&
  'height' in d &&
  typeof d.height === 'number'

export function paneState(json: unknown): PaneState | undefined {
  if (typeof json !== 'object' || json === null || !('diagrams' in json)) return undefined
  const { diagrams } = json
  if (!Array.isArray(diagrams) || !diagrams.every(isDiagram)) return undefined
  const current = 'current' in json && typeof json.current === 'number' ? json.current : undefined
  return { ...json, diagrams, current }
}

export function sourceOf(d: Diagram): DiagramSource | undefined {
  const { kind, source } = d as { kind?: unknown; source?: unknown }
  if ((kind !== 'mermaid' && kind !== 'svg') || typeof source !== 'string' || !source.trim()) return undefined
  return { kind, source }
}

export const closesDir = (paneFile: string): string => `${paneFile.replace(/\.json$/, '')}.closed`

export const closeName = (id: string): string => encodeURIComponent(id).replace(/\./g, '%2E')

export const idOf = (d: Diagram): string | undefined => {
  const id: unknown = (d as { id?: unknown }).id
  return typeof id === 'string' && id ? id : undefined
}

export function closing(paneFile: string): Set<string> {
  let names: string[]
  try {
    names = readdirSync(closesDir(paneFile))
  } catch (err) {
    if (errCode(err) === 'ENOENT' || errCode(err) === 'ENOTDIR') return new Set()
    throw err
  }
  return new Set(
    names.flatMap(n => {
      const id = decodePart(n)
      if (id.ok) return [id.value]
      warnOnce(log, 'diagram close unreadable', id.err, { path: join(closesDir(paneFile), n) })
      return []
    }),
  )
}

export const takesCloses = (s: PaneState): boolean => s.closes === 1

export function askClose(paneFile: string, id: string): void {
  const dir = closesDir(paneFile)
  mkdirSync(dir, { recursive: true })
  if (lstatSync(dir).isSymbolicLink()) throw new Error(`${dir} is a link`)
  const want = realpathSync(dir)
  closeSync(openSync(join(dir, closeName(id)), constants.O_WRONLY | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o644))
  if (realpathSync(dir) !== want || lstatSync(dir).isSymbolicLink()) throw new Error(`${dir} was swapped for a link`)
  const now = new Date()
  try {
    lutimesSync(paneFile, now, now)
  } catch (err) {
    if (errCode(err) !== 'ENOENT') throw err
  }
}

export function withoutClosing<S extends PaneState>(state: S, waiting: ReadonlySet<string>): S {
  if (!waiting.size) return state
  const at = state.diagrams[state.current ?? 0]
  const diagrams = state.diagrams.filter(d => !waiting.has(idOf(d) ?? '\0'))
  const kept = at ? diagrams.indexOf(at) : -1
  const current = Math.max(0, kept >= 0 ? kept : Math.min(state.current ?? 0, diagrams.length - 1))
  return { ...state, diagrams, current }
}

export const pictureId = (d: Diagram): string => basename(d.file, extname(d.file))

export function withoutDiagram<S extends PaneState>(state: S, id: string): S | undefined {
  const at = state.diagrams.findIndex(d => pictureId(d) === id)
  if (at < 0) return undefined
  const index = state.current ?? 0
  const diagrams = state.diagrams.filter((_, n) => n !== at)
  const current = Math.max(0, Math.min(at < index ? index - 1 : index, diagrams.length - 1))
  return { ...state, diagrams, current }
}

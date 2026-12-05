// The diagrams the diagram-pane mod writes: one JSON file per tmux pane or
// background job, listing that session's diagrams as PNGs. The diagram
// viewer and dominusd both read them here.

import { closeSync, constants, fstatSync, lstatSync, lutimesSync, mkdirSync, openSync, readdirSync, realpathSync, rmSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, extname, join } from 'node:path'
import { errCode } from '../core/log.ts'

// Where the mod keeps those files.
export const panesDir = (env: NodeJS.ProcessEnv = process.env): string => `${env.XDG_CACHE_HOME || `${homedir()}/.cache`}/claude-diagram-pane/panes`

// A picture's size in pixels.
export type Image = { width: number; height: number }
export type Diagram = Image & { title: string; file: string }
// `more` is whatever else the mod keeps there (its session), which a close
// writes back as it was.
export type PaneState = { diagrams: Diagram[]; current?: number; [more: string]: unknown }

// The mod's file for a tmux pane, `%12` on socket `s` being `s-12.json`.
export const paneFile = (panes: string, socket: string, pane: string): string => `${panes}/${socket}-${pane.replace('%', '')}.json`

// The mod's file for a background job, which runs outside tmux.
export const jobFile = (panes: string, job: string): string => `${panes}/job-${job}.json`

// A file the mod removes between listing and stat is skipped.
export function newestPane(panes: string): string {
  const newest = readdirSync(panes)
    .filter(name => name.endsWith('.json'))
    .flatMap(name => {
      const stat = statSync(`${panes}/${name}`, { throwIfNoEntry: false })
      return stat ? [{ name, at: stat.mtimeMs }] : []
    })
    .sort((a, b) => b.at - a.at)[0]
  return newest ? `${panes}/${newest.name}` : ''
}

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

// Each diagram is kept whole, with fields dv doesn't read, for a close to
// write back.
export function paneState(json: unknown): PaneState | undefined {
  if (typeof json !== 'object' || json === null || !('diagrams' in json)) return undefined
  const { diagrams } = json
  if (!Array.isArray(diagrams) || !diagrams.every(isDiagram)) return undefined
  const current = 'current' in json && typeof json.current === 'number' ? json.current : undefined
  return { ...json, diagrams, current }
}

// ------------------------------------------------------------ closing

// dv closes a diagram by leaving a request in <pane file>.closed/, one empty
// file named for the diagram's id, which the mod takes on its next change
// (diagram-plugin/hooks/pane.tsx): it drops those tabs, writes the pane file
// again, then removes the requests it took. dv never writes the pane file,
// which the mod writes too, so neither can undo the other: a diagram the mod
// adds meanwhile stays, and a close it hasn't taken yet is only waiting.
// Every reader leaves out what waits to close.
export const closesDir = (paneFile: string): string => `${paneFile.replace(/\.json$/, '')}.closed`

// The id as a file name: no slash, and no dots, so never . or ..
export const closeName = (id: string): string => encodeURIComponent(id).replace(/\./g, '%2E')

export const idOf = (d: Diagram): string | undefined => {
  const id: unknown = (d as { id?: unknown }).id
  return typeof id === 'string' && id ? id : undefined
}

// The ids waiting to close; none when there's no folder.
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
      try {
        return [decodeURIComponent(n)]
      } catch {
        // Not one dv wrote.
        return []
      }
    }),
  )
}

// Whether the mod that writes this file takes close requests (0.5 on): it
// says so in the file. An older one's tabs are closed by rewriting the file.
export const takesCloses = (s: PaneState): boolean => s.closes === 1

// Throws when the request can't be written. The pane file's time is moved
// too, so every viewer watching the folder (dv in the pane and in the Alt+D
// window) reads it again; its contents stay the mod's.
export function askClose(paneFile: string, id: string): void {
  const dir = closesDir(paneFile)
  mkdirSync(dir, { recursive: true })
  // The folder is one a sandboxed agent can write: a link there would have
  // the request made wherever it points.
  if (lstatSync(dir).isSymbolicLink()) throw new Error(`${dir} is a link`)
  // Made empty if it isn't there, and never through a link: the folder is
  // one an agent can write, and a link there truncated would be any file of
  // yours. One swapped for a link after the check above would have it made
  // elsewhere: that's checked after, and the stray file taken back.
  const want = realpathSync(dir)
  const req = join(dir, closeName(id))
  const fd = openSync(req, constants.O_WRONLY | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o644)
  try {
    if (realpathSync(dir) !== want || lstatSync(dir).isSymbolicLink()) {
      const made = fstatSync(fd)
      if (made.size === 0) rmSync(req, { force: true })
      throw new Error(`${dir} was swapped for a link`)
    }
  } finally {
    closeSync(fd)
  }
  const now = new Date()
  try {
    lutimesSync(paneFile, now, now)
  } catch (err) {
    // Gone meanwhile (its session ended): the request waits for nothing.
    if (errCode(err) !== 'ENOENT') throw err
  }
}

// The list less what waits to close, the same diagram current where it
// stays.
export function withoutClosing<S extends PaneState>(state: S, waiting: ReadonlySet<string>): S {
  if (!waiting.size) return state
  const at = state.diagrams[state.current ?? 0]
  const diagrams = state.diagrams.filter(d => !waiting.has(idOf(d) ?? '\0'))
  const kept = at ? diagrams.indexOf(at) : -1
  const current = Math.max(0, kept >= 0 ? kept : Math.min(state.current ?? 0, diagrams.length - 1))
  return { ...state, diagrams, current }
}

// A pane file last written before its tab server started (`started`, tmux's
// #{start_time} in seconds) is an earlier server's: a reboot or a restarted
// server reused the pane's number, and the session that drew those is gone.
// A session that goes on there writes its file afresh as it starts.
export function fromEarlierServer(paneFile: string, started: string): boolean {
  const at = Number(started)
  if (!started || !Number.isFinite(at) || at <= 0) return false
  const st = statSync(paneFile, { throwIfNoEntry: false })
  return !!st && st.mtimeMs < at * 1000
}

// A diagram's id where dominusd serves it: its picture's file name, which
// the mod gives each one once.
export const pictureId = (d: Diagram): string => basename(d.file, extname(d.file))

// The list without the diagram `id`, the same one current where it stays,
// as x in dv leaves it (viewer/diagrams/diagram.ts dropTab). Only the
// listing goes: the picture stays on disk. undefined when it isn't there.
export function withoutDiagram<S extends PaneState>(state: S, id: string): S | undefined {
  const at = state.diagrams.findIndex(d => pictureId(d) === id)
  if (at < 0) return undefined
  const index = state.current ?? 0
  const diagrams = state.diagrams.filter((_, n) => n !== at)
  const current = Math.max(0, Math.min(at < index ? index - 1 : index, diagrams.length - 1))
  return { ...state, diagrams, current }
}

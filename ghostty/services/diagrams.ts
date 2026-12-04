// The diagrams the diagram-pane mod writes: one JSON file per tmux pane or
// background job, listing that session's diagrams as PNGs. The diagram
// viewer and dominusd both read them here.

import { readdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'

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

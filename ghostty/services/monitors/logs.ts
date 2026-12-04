// A log watcher's start: the choices Settings › Monitors › Logs gives the
// form, and what the watcher is told.

import type { Image } from '../../core/images.ts'
import type { Source } from './sources.ts'

// From Settings › Monitors › Logs.
export type LogsOptions = {
  envs: readonly string[]
  levels: readonly string[]
  fors: readonly string[]
  models: readonly string[]
  efforts: readonly string[]
  level: string
  for: string
  model: string
  effort: string
  protect: readonly string[]
}

// `images` were pasted into Watch for, which names each [Image #n].
export type LogsSpec = {
  env: string
  source: Source
  folder: string
  level: string
  for: string
  watchFor: string
  model: string
  effort: string
  protected: boolean
  images?: Image[]
}

// What the log-watcher is told after its first line (/dominus:log-watcher watch).
export const logsLines = (s: LogsSpec): string[] => [
  `Environment: ${s.env}`,
  `Source: ${s.source}`,
  `Folder: ${s.folder}`,
  `Level: ${s.level}`,
  `For: ${s.for}`,
]
// What to watch for goes last in the prompt, as typed, under this label.
export const WATCH_FOR_LABEL = 'Watch for:'

// Running finds the new session by this name.
export const logsName = (env: string): string => `logs ${env}`

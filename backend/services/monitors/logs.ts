import type { Image } from '../../core/images.ts'
import type { Source } from './sources.ts'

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
  kubeconfig?: string
}

export const logsLines = (s: LogsSpec): string[] => [
  `Environment: ${s.env}`,
  `Source: ${s.source}`,
  `Folder: ${s.folder}`,
  `Level: ${s.level}`,
  `For: ${s.for}`,
  ...(s.source === 'kubernetes' && s.kubeconfig ? [`Kubeconfig: ${s.kubeconfig}`] : []),
]
export const WATCH_FOR_LABEL = 'Watch for:'

export const logsName = (env: string): string => `logs ${env}`

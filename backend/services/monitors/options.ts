// What a monitor starts with when its client doesn't say: the attach
// options for a PR and the log watcher's choices, from Settings.

import { type Settings, row } from '../../settings/catalog.ts'
import { MODEL_IDS } from '../../settings/models.ts'
import { type AttachOptions, untilOf, watchOf } from './attach.ts'
import type { LogsOptions } from './logs.ts'

const chosen = (value: string, fallback: string): string => (value === 'default' ? fallback : value)

export const effortChoices = (): string[] => row('newAgent.pr.effort').choices.map(c => c.value).filter(e => e !== 'default')

export const attachDefaults = (v: Settings): Omit<AttachOptions, 'brief'> => ({
  model: chosen(v['newAgent.pr.model'], 'sonnet'),
  effort: chosen(v['newAgent.pr.effort'], 'medium'),
  watch: watchOf(v['monitors.watch']),
  until: untilOf(v['monitors.until']),
})

export const logsDefaults = (v: Settings): LogsOptions => ({
  envs: v['monitors.logs.envs'],
  levels: row('monitors.logs.level').choices.map(c => c.value),
  fors: row('monitors.logs.for').choices.map(c => c.value),
  models: MODEL_IDS,
  efforts: effortChoices(),
  level: v['monitors.logs.level'],
  for: v['monitors.logs.for'],
  model: chosen(v['newAgent.logs.model'], 'haiku'),
  effort: chosen(v['newAgent.logs.effort'], 'low'),
  protect: v['monitors.logs.protected'],
})

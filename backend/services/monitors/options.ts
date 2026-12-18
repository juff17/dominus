import { EffortChoice, type Settings, row } from '../../settings/catalog.ts'
import { type AttachOptions, untilOf, watchOf } from './attach.ts'

const chosen = (value: string, fallback: string): string => (value === 'default' ? fallback : value)

export const effortChoices = (): string[] => row('newAgent.pr.effort').choices.map(c => c.value).filter(e => e !== EffortChoice.Default)

export const attachDefaults = (v: Settings): Omit<AttachOptions, 'brief'> => ({
  model: chosen(v['newAgent.pr.model'], 'sonnet'),
  effort: chosen(v['newAgent.pr.effort'], 'medium'),
  watch: watchOf(v['monitors.watch']),
  until: untilOf(v['monitors.until']),
})

// What Monitors starts with from your settings: the PRs filter, the attach
// options' defaults, the Logs form's choices. The Alt+M popup and dominusd's
// API both open their Monitors state with these.

import { row } from '../../settings/catalog.ts'
import type { Settings } from '../../settings/catalog.ts'
import { MODEL_IDS } from '../../settings/models.ts'
import { load as settings } from '../../settings/settings.ts'
import { untilOf, watchOf } from '../../services/monitors/attach.ts'
import type { StartOptions } from './state.ts'

const chosen = (value: string, fallback: string): string => (value === 'default' ? fallback : value)
// 0 keeps a finished pipeline forever.
const HOUR = 3600_000
const KEEP: Record<string, number> = { '6h': 6 * HOUR, '24h': 24 * HOUR, '3d': 72 * HOUR, '7d': 168 * HOUR }
const keepMsOf = (value: string): number => KEEP[value] ?? 0

export function startOptions(v: Settings = settings()): StartOptions {
  const efforts = row('newAgent.pr.effort').choices.map(c => c.value).filter(e => e !== 'default')
  return {
    fromPrs: v['monitors.pipelines.fromPrs'],
    keepMs: keepMsOf(v['monitors.pipelines.keepFinished']),
    logs: {
      envs: v['monitors.logs.envs'],
      levels: row('monitors.logs.level').choices.map(c => c.value),
      fors: row('monitors.logs.for').choices.map(c => c.value),
      models: MODEL_IDS,
      efforts,
      level: v['monitors.logs.level'],
      for: v['monitors.logs.for'],
      model: chosen(v['newAgent.logs.model'], 'haiku'),
      effort: chosen(v['newAgent.logs.effort'], 'low'),
      protect: v['monitors.logs.protected'],
    },
    role: v['monitors.startOn'],
    edit: () => {
      const now = settings()
      return { editor: now['approvals.editor'], edited: now['approvals.edited'] }
    },
    endedFor: v['hub.endedFor'],
    drafts: v['monitors.drafts'],
    options: {
      models: MODEL_IDS,
      efforts,
      model: chosen(v['newAgent.pr.model'], 'sonnet'),
      effort: chosen(v['newAgent.pr.effort'], 'medium'),
      watch: watchOf(v['monitors.watch']),
      until: untilOf(v['monitors.until']),
      askStop: v['hub.askStopMonitor'],
    },
  }
}

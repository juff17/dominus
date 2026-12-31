import { MonitorState } from '../../agents/classify.ts'
import { sameUrl } from '../../core/pr-label.ts'
import type { RunRow } from './rows.ts'

export type PrMonitor = { key: string; kind: string; state: string }

export function attachedMonitors(running: readonly RunRow[], url: string): PrMonitor[] {
  const u = sameUrl(url)
  return running.filter(r => r.pr && sameUrl(r.pr.url) === u && r.m.state !== MonitorState.Ended && !r.standIn).map(r => ({ key: r.key, kind: r.kind, state: r.m.state }))
}

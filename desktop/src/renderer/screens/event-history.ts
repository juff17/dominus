import type { MonitorEvent, MonitorRun } from '../api.ts'

export type EventRow = { kind: 'event'; key: string; at: number; tag: string; text: string } | { kind: 'run'; key: string; run: number; reason: string; at: number }

export const eventText = (e: MonitorEvent): string => e.line.replace(/^\[[^\]]*\]\s*/, '')

export function eventRows(history: readonly MonitorRun[], fallback: MonitorEvent | null = null): EventRow[] {
  const runs = history.length ? history : fallback ? [{ task: '', startedAt: fallback.at, ended: null, events: [fallback] }] : []
  const rows: EventRow[] = []
  for (let i = runs.length - 1; i >= 0; i--) {
    const r = runs[i]
    if (i < runs.length - 1) rows.push({ kind: 'run', key: `run:${r.task}:${i}`, run: i + 1, reason: r.ended ? r.ended.reason || 'ended' : 'started', at: r.ended?.at ?? r.startedAt })
    for (let j = r.events.length - 1; j >= 0; j--) {
      const e = r.events[j]
      rows.push({ kind: 'event', key: `${r.task}:${i}:${j}`, at: e.at, tag: e.tag, text: eventText(e) })
    }
  }
  return rows
}

export const eventCount = (rows: readonly EventRow[]): number => rows.filter(r => r.kind === 'event').length

const TAG_COLOR: Record<string, string> = {
  push: 'var(--blue)',
  pipeline: 'var(--green)',
  failed: 'var(--red)',
  crash: 'var(--red)',
  error: 'var(--red)',
  comment: 'var(--peach)',
  review: 'var(--peach)',
  approval: 'var(--peach)',
  behind: 'var(--yellow)',
  conflict: 'var(--yellow)',
  stuck: 'var(--yellow)',
  manual: 'var(--mauve)',
}

export const tagColor = (tag: string): string => TAG_COLOR[tag] ?? 'var(--subtext0)'

const TAG_LABEL: Record<string, string> = { stage: 'check' }

export const tagLabel = (tag: string): string => TAG_LABEL[tag] ?? tag

import type { PrFamily } from '../../../../backend/services/monitors/families.ts'
import { sameUrl } from '../../../../backend/core/pr-label.ts'
import type { Agent, RunGroup, StandIn } from '../api.ts'
import type { Member } from './family-model.ts'

export const STATE_GLYPH = { action: '▲', watching: '◉', stale: '◌', ended: '✓' } as const
export const STATE_COLOR = { action: 'var(--peach)', watching: 'var(--rose)', stale: 'var(--subtext0)', ended: 'var(--subtext0)' } as const
export const KIND = { pr: 'PR', pipe: 'PIPE', logs: 'LOGS', other: 'OTHER' } as const

export type Running = { key: string; agentId: string; kind: keyof typeof KIND; group: RunGroup; state: keyof typeof STATE_GLYPH; title: string; target: string; url?: string; forge: string | null; startedAt: number; lastEvent: { line: string; tag: string; at: number } | null; ended: { reason: string; at: number } | null; waits: string[]; handed?: string[]; standIn?: StandIn | null }

export type RunKid = { id: string; member: Member; row: Running | null }
export type RunWork = { id: string; group: RunGroup; family: PrFamily | null; kids: RunKid[]; row: Running }

const AGENT = 'agent:'
export const agentKey = (id: string): string => `${AGENT}${id}`
export const agentOfKey = (key: string | undefined): string | null => (key?.startsWith(AGENT) ? key.slice(AGENT.length) : null)

export const runningOf = (list: readonly Running[]): Running[] =>
  list.flatMap((r): Running[] => (r.group !== 'ended' ? [r] : r.waits.length ? [{ ...r, group: 'needs' }] : []))

function kidsOf(family: PrFamily, rows: readonly Running[]): RunKid[] {
  const known = new Set(family.agents.map(a => a.id))
  const kids = family.agents.flatMap((member): RunKid[] => {
    const own = rows.filter(r => r.agentId === member.id)
    return own.length ? own.map(row => ({ id: row.key, member, row })) : [{ id: agentKey(member.id), member, row: null }]
  })
  const strays = rows.filter(r => !known.has(r.agentId)).map((row): RunKid => ({ id: row.key, member: { id: row.agentId, title: row.title, role: null, part: 'watcher', isLive: false }, row }))
  return [...kids, ...strays]
}

function groupOf(rows: readonly Running[], family: PrFamily | null, needsYou: ReadonlySet<string>): RunGroup {
  return rows.some(r => r.group === 'needs') || family?.agents.some(a => needsYou.has(a.id)) ? 'needs' : 'watching'
}

export function worksOf(list: readonly Running[], families: readonly PrFamily[], agents: readonly Pick<Agent, 'id' | 'lane'>[]): RunWork[] {
  const byKey = new Map(families.map(f => [f.key, f]))
  const needsYou = new Set(agents.filter(a => a.lane === 'needs').map(a => a.id))
  const works = new Map<string, { family: PrFamily | null; rows: Running[] }>()
  for (const row of list) {
    const family = (row.kind === 'pr' && row.url && byKey.get(sameUrl(row.url))) || null
    const id = family?.key ?? row.key
    works.set(id, { family, rows: [...(works.get(id)?.rows ?? []), row] })
  }
  return [...works].map(([id, { family, rows }]) => ({ id, family, row: rows[0], group: groupOf(rows, family, needsYou), kids: family ? kidsOf(family, rows) : [] }))
}

export function firstOf(works: readonly RunWork[]): string | undefined {
  const work = works.find(w => w.group === 'needs') ?? works[0]
  if (!work) return undefined
  return work.kids.find(k => k.row?.group === 'needs')?.id ?? (work.kids.some(k => k.id === work.row.key) || !work.kids.length ? work.row.key : work.kids[0].id)
}

export const lastAt = (r: Running): number => r.lastEvent?.at ?? r.startedAt
export const lastLine = (r: Running): string => (r.ended ? r.ended.reason : (r.lastEvent?.line ?? ''))

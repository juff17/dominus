import { createHash } from 'node:crypto'
import { dirname, join } from 'node:path'
import { settledIn } from '../../agents/proposals.ts'
import { dir, file } from '../../core/contract.ts'
import { type JsonRecord, isRecord } from '../../core/json.ts'
import { settingsFile } from '../../settings/settings.ts'

export type Shape = { as: 'whole' } | { as: 'map'; in: string | null } | { as: 'list'; in: string } | { as: 'folder' } | { as: 'marks' } | { as: 'lines' }
export type Kind = { name: string; words: string; path: string; shape: Shape; pretty?: boolean; isAsked?: boolean; settlesTo?: string; asksRemoval?: (value: unknown) => boolean }

const whole: Shape = { as: 'whole' }
const folder: Shape = { as: 'folder' }
const mapIn = (key: string | null): Shape => ({ as: 'map', in: key })
const listIn = (key: string): Shape => ({ as: 'list', in: key })

export function kinds(): Kind[] {
  const state = dir('state')
  const beside = dirname(settingsFile())
  const monitors = (name: string): string => join(beside, 'monitors', name)
  const logs = (name: string): string => join(state, 'log-center', name)
  const approvals = file('approvals')
  return [
    { name: 'reviewed', words: 'agents marked as seen', path: join(state, 'reviewed'), shape: { as: 'marks' } },
    { name: 'viewed', words: 'files marked as viewed', path: join(state, 'viewed'), shape: folder },
    { name: 'flags', words: 'review flags', path: join(state, 'flags'), shape: folder },
    { name: 'hub', words: 'home screen layout', path: join(beside, 'hub.json'), shape: whole, pretty: true, isAsked: true },
    { name: 'attached', words: 'options of PR monitors', path: monitors('attached.json'), shape: mapIn(null), pretty: true },
    { name: 'handoffs', words: 'handoffs to monitors', path: monitors('handoffs.json'), shape: mapIn(null) },
    { name: 'autowatch', words: 'pipelines watched by themselves', path: monitors('autowatch.json'), shape: whole },
    { name: 'red-main', words: 'failed main pipelines', path: monitors('red-main.json'), shape: whole },
    { name: 'running', words: 'running monitors', path: monitors('running.json'), shape: whole },
    { name: 'closed-monitors', words: 'closed monitors', path: monitors('closed-monitors.json'), shape: whole },
    { name: 'open-prs', words: 'open PRs', path: monitors('open-prs.json'), shape: whole },
    { name: 'merge-cleanup', words: 'agents to close after a merge', path: monitors('merge-cleanup.json'), shape: whole },
    { name: 'close-picks', words: 'agents picked to close after a merge', path: monitors('close-picks.json'), shape: mapIn('sessions') },
    { name: 'review-agents', words: 'started reviewers', path: monitors('review-agents.json'), shape: mapIn(null), pretty: true },
    { name: 'held-starts', words: 'agents waiting for trust', path: monitors('held-starts.json'), shape: whole },
    { name: 'session-links', words: 'PRs and tickets of past agents', path: monitors('session-links.json'), shape: mapIn('sessions') },
    { name: 'in-work', words: 'agents at work', path: join(state, 'in-work.json'), shape: whole },
    { name: 'former-sessions', words: 'sessions of agents before a /clear', path: join(state, 'former-sessions.json'), shape: mapIn('agents') },
    { name: 'todos', words: 'todos', path: file('todos'), shape: listIn('items'), pretty: true, isAsked: true, asksRemoval: v => isRecord(v) && !v.done },
    { name: 'notes', words: 'notes', path: file('notes'), shape: folder, isAsked: true },
    { name: 'history', words: 'past agents', path: join(state, 'history.json'), shape: mapIn('agents') },
    { name: 'ticket-links', words: 'agents of tickets', path: join(beside, 'tickets', 'links.json'), shape: mapIn(null) },
    { name: 'log-watchers', words: 'log watchers', path: logs('watchers.json'), shape: listIn('items'), isAsked: true, asksRemoval: () => true },
    { name: 'log-reports', words: 'log reports', path: logs('reports.json'), shape: listIn('items'), isAsked: true },
    { name: 'log-chats', words: 'log chats', path: logs('chats.json'), shape: listIn('items'), isAsked: true },
    { name: 'log-selections', words: 'lines picked in logs', path: logs('selections.json'), shape: listIn('items') },
    { name: 'log-comments', words: 'comments on logs', path: logs('comments.json'), shape: listIn('items'), isAsked: true },
    { name: 'approvals', words: 'approvals', path: approvals, shape: folder, pretty: true, isAsked: true, settlesTo: 'settled' },
    { name: 'settled', words: 'settled approvals', path: settledIn(approvals), shape: folder, pretty: true },
    { name: 'sent', words: 'record of what was sent', path: join(approvals, 'log.jsonl'), shape: { as: 'lines' } },
    { name: 'approval-history', words: 'approval history', path: join(state, 'approval-history.json'), shape: listIn('approvals'), isAsked: true },
    { name: 'drafts', words: 'ticket drafts', path: join(beside, 'tickets', 'drafts'), shape: folder, isAsked: true },
  ]
}

export const isFolder = (k: Pick<Kind, 'shape'>): boolean => k.shape.as === 'folder' || k.shape.as === 'marks'

export type Piece = { id: string; body: string | null }
export const HEAD = ''

export const sumOf = (body: string | null): string => (body === null ? '' : createHash('sha256').update(body).digest('base64url').slice(0, 22))
const text = (v: unknown): string => JSON.stringify(v) ?? 'null'
const wholeHead = (value: unknown): Piece[] => [{ id: HEAD, body: text({ whole: value }) }]

function listPieces(list: readonly unknown[]): Piece[] {
  const seen = new Map<string, number>()
  return list.map(item => {
    const body = text(item)
    const id = isRecord(item) && typeof item.id === 'string' ? `i:${item.id}` : `x:${sumOf(body)}`
    const n = seen.get(id) ?? 0
    seen.set(id, n + 1)
    return { id: n ? `${id}:${n}` : id, body }
  })
}

export const linePieces = (lines: readonly unknown[], from = 1): Piece[] => lines.map((line, i) => ({ id: `l:${from + i}`, body: text(line) }))

export function split(shape: Shape, value: unknown): Piece[] {
  if (shape.as === 'lines') return linePieces(value as unknown[])
  if (shape.as !== 'map' && shape.as !== 'list') return wholeHead(value)
  const inner = shape.in === null ? value : isRecord(value) ? value[shape.in] : undefined
  if (shape.as === 'list' ? !Array.isArray(inner) : !isRecord(inner)) return wholeHead(value)
  const rest = shape.in === null ? null : { ...(value as JsonRecord), [shape.in]: null }
  const pieces = shape.as === 'list' ? listPieces(inner as unknown[]) : Object.entries(inner as JsonRecord).map(([key, v]) => ({ id: `k:${key}`, body: text(v) }))
  return [{ id: HEAD, body: text({ rest }) }, ...pieces]
}

export function joined(shape: Shape, pieces: readonly Piece[]): unknown {
  const bodies = (list: readonly Piece[]): unknown[] => JSON.parse(`[${list.map(p => p.body).join(',')}]`)
  if (shape.as === 'lines') return bodies(pieces)
  const head = pieces.find(p => p.id === HEAD)
  if (!head) return undefined
  const saved = JSON.parse(head.body ?? 'null') as { whole: unknown } | { rest: JsonRecord | null }
  if (!('rest' in saved)) return saved.whole
  const own = pieces.filter(p => p.id !== HEAD)
  const values = bodies(own)
  const inner = shape.as === 'list' ? values : Object.fromEntries(own.map((p, i) => [p.id.slice(2), values[i]]))
  const key = shape.as === 'map' || shape.as === 'list' ? shape.in : null
  return key === null || saved.rest === null ? inner : { ...saved.rest, [key]: inner }
}

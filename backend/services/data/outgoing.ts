import { type JsonRecord, isRecord } from '../../core/json.ts'
import { t } from '../../core/text.ts'
import type { Kind } from './kinds.ts'

const Sent = { No: 0, Maybe: 1, Yes: 2 } as const
type Sent = (typeof Sent)[keyof typeof Sent]

const SETTLED: ReadonlySet<unknown> = new Set(['done', 'rejected', 'handed'])
const MAY_GO: ReadonlySet<unknown> = new Set(['pending', 'scheduled', 'failed'])
const UNFILED: ReadonlySet<unknown> = new Set(['ready', 'revising', 'refused', 'filing'])

const recordIn = (body: string | null): JsonRecord => {
  const v: unknown = JSON.parse(body ?? 'null')
  return isRecord(v) ? v : {}
}

function approvalSent(p: JsonRecord): Sent {
  if (SETTLED.has(p.status)) return Sent.Yes
  const result = isRecord(p.result) ? p.result : {}
  return p.running || (p.status === 'failed' && (result.isCutOff === true || result.isForUser === true)) ? Sent.Maybe : Sent.No
}

const draftSent = (d: JsonRecord): Sent => (d.state === 'filed' ? Sent.Yes : isRecord(d.refused) && d.refused.by === 'unsure' ? Sent.Maybe : Sent.No)

export function sentOf(kind: Pick<Kind, 'name'>, body: string | null): Sent {
  if (kind.name === 'approvals') return approvalSent(recordIn(body))
  return kind.name === 'drafts' ? draftSent(recordIn(body)) : Sent.No
}

const heldApproval = ({ running: _, ...p }: JsonRecord, now: number): JsonRecord => ({ ...p, status: 'failed', reported: false, result: { ok: false, message: t('data.maybeSent'), at: now, auto: false, isCutOff: true, isForUser: true } })
const heldDraft = (d: JsonRecord, now: number): JsonRecord => ({ ...d, state: 'refused', refused: { at: now, err: t('data.maybeFiled'), by: 'unsure' }, updatedAt: now })

export function held(kind: Pick<Kind, 'name'>, body: string | null, now: number): string | null {
  const v = recordIn(body)
  if (kind.name === 'approvals' && MAY_GO.has(v.status)) return JSON.stringify(heldApproval(v, now))
  if (kind.name === 'drafts' && UNFILED.has(v.state)) return JSON.stringify(heldDraft(v, now))
  return body
}

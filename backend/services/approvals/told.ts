import { num, rec, str } from '../../core/json.ts'
import { parsePrUrl } from '../../core/pr-url.ts'
import type { Events, RetriedJob } from '../../server/module.ts'
import type { Stored } from './types.ts'

type Handed = NonNullable<Events['approval settled']['handoff']>

export function settledHandoff(p: Stored): Handed | null {
  if ((p.kind !== 'open' && p.kind !== 'push') || p.status !== 'done') return null
  const result = rec(p.result)
  const url = p.kind === 'open' ? str(result.url) : str(p.pr?.url)
  const text = str(p.handoff)
  return url && text ? { url, handoff: { at: num(result.at) || p.at, session: p.session, isOpening: p.kind === 'open', text } } : null
}

export function retriedJob(p: Stored): RetriedJob | null {
  if (p.kind !== 'retry' || p.status !== 'done') return null
  const { id, run_id: runId } = rec(p.job)
  return { id: str(id), runId: String(runId ?? '') }
}

export function openedPr(p: Stored): Events['pr opened'] | null {
  if (p.kind !== 'open' || p.status !== 'done') return null
  const url = str(rec(p.result).url)
  const pr = parsePrUrl(url)
  return pr && { ...pr, id: p.id, url, openedBy: str(p.claude_session) }
}

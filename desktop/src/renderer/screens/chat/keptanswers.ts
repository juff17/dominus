import { State, agentNow } from '../../api.ts'
import { keptBy } from '../../unsent.ts'
import { type Picked, isPicked } from './model.ts'

type Given = { at: number; given: readonly Picked[] }
const askedSince = (agentId: string): number | undefined => {
  const a = agentNow(agentId)
  return a?.state === State.Needs ? a.since : undefined
}
const kept = keptBy<Given & { askId: string; since: number | undefined }>('sending your answers', ({ given, since }, id) => given.some(isPicked) && since !== undefined && askedSince(id) === since)

export function answersFor(agentId: string, askId: string): Given | null {
  const was = kept.get(agentId)
  return was?.askId === askId ? { at: was.at, given: was.given } : null
}
export const keepAnswers = (agentId: string, askId: string, now: Given): void => void kept.set(agentId, { ...now, askId, since: askedSince(agentId) })
export function dropAnswers(agentId: string, askId: string): void {
  if (kept.get(agentId)?.askId === askId) kept.delete(agentId)
}

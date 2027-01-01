import type { ApiEvent } from '../../../backend/core/api.ts'
import { num, rec, records } from '../../../backend/core/json.ts'

const asksIn = (counts: unknown): number => num(rec(counts).needs) + num(rec(counts).proposals)

export function waitingWatch(): (ev: ApiEvent) => boolean {
  let asks = 0
  let untrusted = 0
  return ({ type, data }) => {
    const said = rec(data)
    if (type === 'snapshot') {
      asks = asksIn(said.counts)
      untrusted = records(said.untrusted).length
    }
    if (type === 'changes') {
      const { counts } = rec(said.rest)
      const repos = rec(said.lists).untrusted
      if (counts) asks = asksIn(counts)
      if (repos) untrusted = 'all' in rec(repos) ? records(rec(repos).all).length : num(rec(repos).n)
    }
    return asks + untrusted > 0
  }
}

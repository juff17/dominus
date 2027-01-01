import type { ApiEvent } from '../../../backend/core/api.ts'
import { num, rec, records } from '../../../backend/core/json.ts'

export function waitingWatch(): (ev: ApiEvent) => boolean {
  const waits = { needs: 0, proposals: 0, untrusted: 0 }
  return ({ type, data }) => {
    const said = rec(data)
    if (type === 'snapshot') {
      waits.needs = num(rec(said.counts).needs)
      for (const list of ['proposals', 'untrusted'] as const) waits[list] = records(said[list]).length
    }
    if (type === 'changes') {
      const { counts } = rec(said.rest)
      if (counts) waits.needs = num(rec(counts).needs)
      for (const list of ['proposals', 'untrusted'] as const) {
        const change = rec(said.lists)[list]
        if (change) waits[list] = 'all' in rec(change) ? records(rec(change).all).length : num(rec(change).n)
      }
    }
    return waits.needs + waits.proposals + waits.untrusted > 0
  }
}

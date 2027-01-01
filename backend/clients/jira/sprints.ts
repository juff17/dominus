import { list, text as str } from '../../core/coerce.ts'
import { rec } from '../../core/json.ts'
import type { Sprint } from './tracker.ts'

const sprintOf = (s: unknown): Sprint => ({
  id: str(rec(s).id),
  name: str(rec(s).name),
  ends: str(rec(s).endDate) || undefined,
  starts: str(rec(s).startDate) || undefined,
})

export function pickSprint(values: unknown): { sprint: Sprint | null; others: string[]; next?: Sprint } {
  const all = list(values).map(s => ({ s: sprintOf(s), state: str(rec(s).state) }))
  const active = all
    .filter(x => x.state === 'active')
    .map(x => x.s)
    .sort((a, b) => (b.starts ?? '').localeCompare(a.starts ?? ''))
  const future = all
    .filter(x => x.state === 'future')
    .map(x => x.s)
    .sort((a, b) => (a.starts ?? '9').localeCompare(b.starts ?? '9'))
  return { sprint: active[0] ?? null, others: active.slice(1).map(s => s.name), next: future[0] }
}

import type { HostResult, Pr } from './prs.ts'

export const PrFlag = { Mine: 'mine', Review: 'review', Asked: 'asked' } as const
type PrFlag = (typeof PrFlag)[keyof typeof PrFlag]
export function merge(into: Map<string, Pr>, prs: (Pr | null)[], ...flags: PrFlag[]): void {
  for (const pr of prs) {
    if (!pr) continue
    const had = into.get(pr.url) ?? pr
    for (const flag of flags) had[flag] = true
    into.set(pr.url, had)
  }
}

export function withWatched(prs: readonly Pr[], found: readonly (Pr | null)[]): Pr[] {
  const out = new Map(prs.map(p => [p.url, p]))
  for (const pr of found) if (pr && !out.has(pr.url)) out.set(pr.url, { ...pr, watched: true })
  return [...out.values()]
}

type Lost = { mine?: boolean; asked?: boolean; review?: boolean }

export function withLost(prs: readonly Pr[], before: HostResult | undefined, lost: Lost): Pr[] {
  const had = new Map((before?.prs ?? []).filter(p => !p.watched).map(p => [p.url, p]))
  const listed = new Set(prs.map(p => p.url))
  const isLost = (p: Pr): boolean => (lost.mine && p.mine) || (lost.asked && p.asked) || (lost.review && p.review && !p.asked) || false
  return [
    ...prs.map(p => (lost.asked && had.get(p.url)?.asked ? { ...p, asked: true, review: true } : p)),
    ...[...had.values()].filter(p => !listed.has(p.url) && isLost(p)).map(p => ({ ...p, mark: '', sha: '' })),
  ]
}

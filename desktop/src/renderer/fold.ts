const FIRST = 3

export const groupMax = (isLimited: unknown, max: unknown): number => (isLimited === true && typeof max === 'number' ? max : Number.POSITIVE_INFINITY)

export const PAGE = 100
const MOST_COUNTED = 200
const MOST_READ = 5000

export const countOf = (n: number): string => (n > MOST_COUNTED ? `${MOST_COUNTED}+` : `${n}`)

export const canPage = (p: { loaded: number; total: number; limit: number; isWaiting: boolean }): boolean => p.loaded < p.total && (p.isWaiting || (p.loaded >= p.limit && p.limit < MOST_READ))

export function folded<T extends { id: string }>(rows: readonly T[], selected: string | undefined, isOpen: boolean, first = FIRST): { shown: readonly T[]; hidden: number } {
  if (isOpen || rows.length <= first) return { shown: rows, hidden: 0 }
  const shown = rows.filter((r, i) => i < first || r.id === selected)
  return { shown, hidden: rows.length - shown.length }
}

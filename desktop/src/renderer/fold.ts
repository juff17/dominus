export const FIRST = 3

export const groupMax = (isLimited: unknown, max: unknown): number => (isLimited === true && typeof max === 'number' ? max : Number.POSITIVE_INFINITY)

export const countOf = (loaded: number, isCut: boolean): string => `${loaded}${isCut ? '+' : ''}`

export function folded<T extends { id: string }>(rows: readonly T[], selected: string | undefined, isOpen: boolean, first = FIRST): { shown: readonly T[]; hidden: number } {
  if (isOpen || rows.length <= first) return { shown: rows, hidden: 0 }
  const shown = rows.filter((r, i) => i < first || r.id === selected)
  return { shown, hidden: rows.length - shown.length }
}

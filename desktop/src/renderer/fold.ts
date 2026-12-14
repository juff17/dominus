export const FIRST = 3

export function folded<T extends { id: string }>(rows: readonly T[], selected: string | undefined, isOpen: boolean): { shown: readonly T[]; hidden: number } {
  if (isOpen || rows.length <= FIRST) return { shown: rows, hidden: 0 }
  const shown = rows.filter((r, i) => i < FIRST || r.id === selected)
  return { shown, hidden: rows.length - shown.length }
}

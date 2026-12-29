export function tabStep(key: string, at: number, of: number): number | null {
  if (!of) return null
  if (key === 'Home') return 0
  if (key === 'End') return of - 1
  if (key === 'ArrowRight') return (at + 1) % of
  if (key === 'ArrowLeft') return at <= 0 ? of - 1 : at - 1
  return null
}

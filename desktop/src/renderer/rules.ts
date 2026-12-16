export function moveRule<T>(rules: readonly T[], i: number, by: -1 | 1): T[] {
  const j = i + by
  if (i < 0 || j < 0 || i >= rules.length || j >= rules.length) return [...rules]
  const out = [...rules]
  ;[out[i], out[j]] = [out[j], out[i]]
  return out
}

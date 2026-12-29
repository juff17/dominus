import { HUES, hueAt } from '../../palette.ts'

export type EpicColors = ReadonlyMap<string, string>

export function epicColors(tickets: readonly { parent?: string }[]): EpicColors {
  const names = [...new Set(tickets.flatMap(t => t.parent || []))].sort()
  const taken = new Set<number>()
  const colors = new Map<string, string>()
  for (const name of names) {
    if (taken.size === HUES.length) taken.clear()
    let at = hueAt(name, HUES.length)
    while (taken.has(at)) at = (at + 1) % HUES.length
    taken.add(at)
    colors.set(name, HUES[at] ?? '')
  }
  return colors
}

import type { Mutant } from './mutants.ts'

export type Harmless = { file: string; was: string; now: string; why: string; place?: string }
export type Baseline = Record<string, number>
export type Tally = { area: string; caught: number; timedOut: number; survivors: Mutant[]; harmless: number }

export const scoreOf = ({ caught, survivors }: Pick<Tally, 'caught' | 'survivors'>): number => {
  const tried = caught + survivors.length
  return tried === 0 ? 100 : Math.floor((caught / tried) * 1000) / 10
}

const fits = (h: Harmless, m: Mutant): boolean => h.file === m.file && h.was === m.was && h.now === m.now && (h.place === undefined || h.place === m.place)

export function setAside(mutants: readonly Mutant[], harmless: readonly Harmless[]): { left: Mutant[]; problems: string[] } {
  const known = new Set<Mutant>()
  const problems: string[] = []
  for (const h of harmless) {
    const found = mutants.filter(m => fits(h, m))
    const name = `${h.file}: ${h.was} => ${h.now}`
    if (!h.why.trim()) problems.push(`Give the reason it is harmless: ${name}`)
    if (found.length === 0) problems.push(`The code changed, so take this entry out of harmless.json: ${name}`)
    if (found.length > 1) problems.push(`It fits more than one line. Add "place" to this entry in harmless.json: ${name}\n${found.map(m => `  for line ${m.line}: ${JSON.stringify(m.place)}`).join('\n')}`)
    for (const m of found) known.add(m)
  }
  return { left: mutants.filter(m => !known.has(m)), problems }
}

export function drops(tallies: readonly Tally[], baseline: Baseline): string[] {
  return tallies.flatMap(t => {
    const saved = baseline[t.area]
    if (saved === undefined) return [`${t.area} has no saved score. Run npm run mutation -- ${t.area} --save`]
    return scoreOf(t) < saved ? [`${t.area} scored ${scoreOf(t)}, below its saved ${saved}. Catch the survivors above with a test, or record a harmless one in scripts/mutation/harmless.json`] : []
  })
}

export function raised(tallies: readonly Tally[], baseline: Baseline): Baseline {
  const out = { ...baseline }
  for (const t of tallies) out[t.area] = Math.max(scoreOf(t), baseline[t.area] ?? 0)
  return out
}

const short = (text: string): string => (text.length > 200 ? `${text.slice(0, 200)}…` : text)

export function report(t: Tally): string {
  const tried = t.caught + t.survivors.length
  const lines = t.survivors.map(m => `  ${m.file}:${m.line} [${m.kind}]\n    - ${short(m.was)}\n    + ${short(m.now)}`)
  return [`${t.area}: ${scoreOf(t)} (${t.caught} of ${tried} caught, ${t.timedOut} by running out of time, ${t.harmless} harmless left out)`, ...lines].join('\n')
}

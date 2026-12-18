import { type Draft, DraftBy } from './draft-model.ts'

type Version = Draft['versions'][number]
export const Who = { You: 'You', Agent: 'Agent' } as const
export type Who = (typeof Who)[keyof typeof Who]
export type Said = { key: string; at: number; who: Who; text: string; quote: string; tail: string; made: { n: number; label: string } | null }
export type Thread = { id: string; says: Said[]; canReply: boolean }

const partsOf = (label: string): [number, number] => {
  const [major, minor = 0] = label.split('.').map(Number)
  return [major || 0, minor]
}
const isAfter = (a: string, b: string): boolean => {
  const [x, y] = [partsOf(a), partsOf(b)]
  return x[0] > y[0] || (x[0] === y[0] && x[1] > y[1])
}

export function threadsOf(d: Pick<Draft, 'notes' | 'versions' | 'version'>, asOf?: number): Thread[] {
  const labelOf = (n: number) => d.versions.find(v => v.n === n)?.label ?? ''
  const here = labelOf(asOf ?? d.version)
  const savedAt = asOf === undefined || asOf === d.version ? Infinity : (d.versions.find(v => v.n === asOf)?.at ?? 0)
  const isLater = (n: number) => asOf !== undefined && isAfter(labelOf(n), here)
  const majors = new Map<string, Set<number>>()
  const join = (id: string, n: number) => majors.set(id, (majors.get(id) ?? new Set()).add(partsOf(labelOf(n))[0]))
  for (const n of d.notes) join(n.replyTo ?? n.id, n.answered?.version ?? d.version)
  for (const v of d.versions) join(`v${v.n}`, v.n)
  const threads = new Map<string, Thread>()
  const say = (id: string, said: Said) => {
    const t = threads.get(id)
    if (t) t.says.push(said)
    else threads.set(id, { id, says: [said], canReply: majors.get(id)?.has(partsOf(here)[0]) ?? false })
  }
  const madeIn = (a: NonNullable<Draft['notes'][number]['answered']>) => d.versions.find(v => v.n === a.version && v.at === a.at)
  const byAge = [...d.notes].sort((a, b) => a.at - b.at)
  const answering = new Set(byAge.flatMap(n => (n.answered ? [madeIn(n.answered)?.n] : [])))
  for (const v of d.versions)
    if (v.at <= savedAt && !isLater(v.n) && v.by === DraftBy.Agent && v.why && !answering.has(v.n)) say(`v${v.n}`, { key: `v${v.n}`, at: v.at, who: Who.Agent, text: v.why, quote: '', tail: '', made: { n: v.n, label: v.label } })
  for (const n of byAge) {
    if (n.at > savedAt) continue
    const id = n.replyTo ?? n.id
    const a = n.answered
    const v = a && madeIn(a)
    const isAnswered = !!a && a.at <= savedAt
    if (isAnswered && isLater(a.version)) continue
    say(id, { key: n.id, at: n.at, who: Who.You, text: n.text, quote: n.quote ?? '', tail: isAnswered ? '' : !a ? 'waiting for the agent' : v ? `answered in v${v.label}` : 'answered later', made: null })
    if (isAnswered) say(id, { key: `${n.id}-answer`, at: a.at, who: Who.Agent, text: a.reply || v?.why || (v ? '' : 'No change needed.'), quote: '', tail: '', made: v ? { n: v.n, label: v.label } : null })
  }
  for (const t of threads.values()) t.says = [t.says[0], ...t.says.slice(1).sort((a, b) => a.at - b.at)]
  return [...threads.values()].sort((a, b) => a.says[0].at - b.says[0].at)
}

export const madeBy = (threads: readonly Thread[], n: number): Said | undefined => threads.flatMap(t => t.says).find(s => s.made?.n === n)

export type Major = { major: Version; minors: Version[] }

export function historyOf(versions: readonly Version[]): Major[] {
  const out = new Map<number, Major>()
  for (const v of versions) {
    const [major] = partsOf(v.label)
    const under = out.get(major)
    if (under) under.minors.unshift(v)
    else out.set(major, { major: v, minors: [] })
  }
  return [...out.values()].reverse()
}

export const nextMajor = (versions: readonly Version[]): number => Math.max(0, ...versions.map(v => partsOf(v.label)[0])) + 1

export function nextMinor(versions: readonly Version[], label: string): string {
  const [major] = partsOf(label)
  return `${major}.${Math.max(...versions.map(v => partsOf(v.label)).filter(p => p[0] === major).map(p => p[1])) + 1}`
}

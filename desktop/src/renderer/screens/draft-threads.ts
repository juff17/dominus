import type { Draft } from './draft-model.ts'

type Version = Draft['versions'][number]
export type Said = { key: string; at: number; who: 'You' | 'Agent'; text: string; quote: string; tail: string; made: { n: number; label: string } | null }
export type Thread = { id: string; says: Said[] }

export function threadsOf(d: Pick<Draft, 'notes' | 'versions'>, asOf?: number): Thread[] {
  const savedAt = asOf === undefined ? Infinity : (d.versions.find(v => v.n === asOf)?.at ?? 0)
  const threads = new Map<string, Thread>()
  const say = (id: string, said: Said) => {
    const t = threads.get(id)
    if (t) t.says.push(said)
    else threads.set(id, { id, says: [said] })
  }
  const madeIn = (a: NonNullable<Draft['notes'][number]['answered']>) => d.versions.find(v => v.n === a.version && v.at === a.at)
  const byAge = [...d.notes].sort((a, b) => a.at - b.at)
  const answering = new Set(byAge.flatMap(n => (n.answered ? [madeIn(n.answered)?.n] : [])))
  for (const v of d.versions)
    if (v.n <= (asOf ?? v.n) && v.by === 'agent' && v.why && !answering.has(v.n)) say(`v${v.n}`, { key: `v${v.n}`, at: v.at, who: 'Agent', text: v.why, quote: '', tail: '', made: { n: v.n, label: v.label } })
  for (const n of byAge) {
    if (n.at > savedAt) continue
    const id = n.replyTo ?? n.id
    const a = n.answered
    const v = a && madeIn(a)
    const isAnswered = !!a && a.at <= savedAt
    say(id, { key: n.id, at: n.at, who: 'You', text: n.text, quote: n.quote ?? '', tail: isAnswered ? '' : !a ? 'waiting for the agent' : v ? `answered in v${v.label}` : 'answered later', made: null })
    if (isAnswered) say(id, { key: `${n.id}-answer`, at: a.at, who: 'Agent', text: a.reply || v?.why || (v ? '' : 'No change needed.'), quote: '', tail: '', made: v ? { n: v.n, label: v.label } : null })
  }
  for (const t of threads.values()) t.says = [t.says[0], ...t.says.slice(1).sort((a, b) => a.at - b.at)]
  return [...threads.values()].sort((a, b) => a.says[0].at - b.says[0].at)
}

export const madeBy = (threads: readonly Thread[], n: number): Said | undefined => threads.flatMap(t => t.says).find(s => s.made?.n === n)

export type Major = { major: Version; minors: Version[] }

export function historyOf(versions: readonly Version[]): Major[] {
  const out: Major[] = []
  for (const v of versions) {
    const last = out.at(-1)
    if (last && v.label.includes('.')) last.minors.unshift(v)
    else out.push({ major: v, minors: [] })
  }
  return out.reverse()
}

export const nextMajor = (label: string): number => Number.parseInt(label || '0', 10) + 1

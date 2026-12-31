import type { Command } from '../../../../../backend/services/chat/api.ts'

export type Found = Command & { at: readonly number[] }

const SLASH = /^\/(\S*)$/
const WORD_EDGE = /[-:_./\s]/

export const slashIn = (text: string): string | null => SLASH.exec(text)?.[1].toLowerCase() ?? null

const run = (from: number, n: number): number[] => Array.from({ length: n }, (_, i) => from + i)

type Spot = { score: number; at: readonly number[] }

function wordAt(name: string, q: string): Spot | null {
  const own = name.lastIndexOf(':') + 1
  let best: Spot | null = null
  for (let i = name.indexOf(q); i >= 0; i = name.indexOf(q, i + 1)) {
    const score = name === q || (i === own && own + q.length === name.length) ? 500 : i === 0 || i === own ? 400 : WORD_EDGE.test(name[i - 1]) ? 300 : 200
    if (!best || score > best.score) best = { score, at: run(i, q.length) }
  }
  return best
}

function lettersFrom(name: string, q: string, from: number): number[] | null {
  const at: number[] = []
  let i = from - 1
  for (const c of q) {
    i = name.indexOf(c, i + 1)
    if (i < 0) return null
    at.push(i)
  }
  return at
}

function letters(name: string, q: string): Spot | null {
  let best: number[] | null = null
  for (let i = name.indexOf(q[0]); i >= 0; i = name.indexOf(q[0], i + 1)) {
    const at = lettersFrom(name, q, i)
    if (at && (!best || at[at.length - 1] - at[0] < best[best.length - 1] - best[0])) best = at
  }
  if (!best) return null
  const spread = best[best.length - 1] - best[0] + 1 - q.length
  const edges = best.filter(i => i === 0 || WORD_EDGE.test(name[i - 1])).length
  return { score: 100 - spread + edges * 5, at: best }
}

function spotIn(c: Command, q: string): Spot | null {
  const name = c.name.toLowerCase()
  const word = wordAt(name, q)
  if (word) return word
  if (c.aliases.some(a => a.toLowerCase().startsWith(q))) return { score: 350, at: [] }
  const spread = letters(name, q)
  if (spread) return spread
  return q.length > 2 && ` ${c.what.toLowerCase()}`.includes(` ${q}`) ? { score: 10, at: [] } : null
}

export function findCommands(all: readonly Command[], q: string): Found[] {
  if (!q) return all.map(c => ({ ...c, at: [] }))
  return all
    .flatMap(c => {
      const spot = spotIn(c, q)
      return spot ? [{ c, spot }] : []
    })
    .sort((a, b) => b.spot.score - a.spot.score || a.c.name.length - b.c.name.length || a.c.name.localeCompare(b.c.name))
    .map(({ c, spot }) => ({ ...c, at: spot.at }))
}

export function hintFor(all: readonly Command[], text: string): string {
  const name = /^\/(\S+) $/.exec(text)?.[1]
  return all.find(c => c.name === name)?.args ?? ''
}

export type Piece = { text: string; isHit: boolean }
export function piecesOf(name: string, at: readonly number[]): Piece[] {
  const hits = new Set(at)
  const out: Piece[] = []
  Array.from(name).forEach((c, i) => {
    const last = out.at(-1)
    const isHit = hits.has(i)
    if (last?.isHit === isHit) last.text += c
    else out.push({ text: c, isHit })
  })
  return out
}

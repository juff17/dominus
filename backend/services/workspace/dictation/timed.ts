export type Word = { text: string; from: number; to: number }
type Tokens = { tokens: readonly string[]; timestamps: readonly number[]; durations: readonly number[] }

const SKIPPED = 3
const SPOKEN = /[\p{L}\p{N}]/u

export function wordsOf({ tokens, timestamps, durations }: Tokens, leadIn: number): Word[] {
  const words: Word[] = []
  for (const [i, token] of tokens.entries()) {
    const from = Math.max(0, timestamps[i] - leadIn)
    const to = Math.max(0, timestamps[i] + durations[i] - leadIn)
    const last = words.at(-1)
    if (last && !/^\s/.test(token)) {
      last.text += token
      if (SPOKEN.test(token)) last.to = to
    } else words.push({ text: token.trimStart(), from, to })
  }
  return words.filter(w => w.text)
}

export const textOf = (words: readonly Word[]): string => words.map(w => w.text).join(' ')

const middle = (w: Word): number => (w.from + w.to) / 2

export function withSkipped(before: readonly Word[], now: readonly Word[]): Word[] {
  const out: Word[] = []
  let end = -Infinity
  for (const next of [...now, null]) {
    const missing = before.filter(w => middle(w) > end && middle(w) < (next?.from ?? Infinity))
    if (missing.length >= SKIPPED) out.push(...missing)
    if (!next) break
    out.push(next)
    end = next.to
  }
  return out
}

export function splitAt(words: readonly Word[], secs: number): [Word[], Word[]] {
  const at = words.findIndex(w => middle(w) >= secs)
  if (at < 0) return [[...words], []]
  return [words.slice(0, at), words.slice(at).map(w => ({ ...w, from: Math.max(0, w.from - secs), to: w.to - secs }))]
}

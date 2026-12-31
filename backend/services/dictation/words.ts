const escaped = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

export function replaceWords(text: string, words: readonly string[]): string {
  const pairs = new Map(
    words.flatMap(f => {
      const at = f.indexOf('=')
      const [heard, meant] = [f.slice(0, at).trim(), f.slice(at + 1).trim()]
      return at > 0 && heard && meant ? [[heard.toLowerCase().replace(/\s+/g, ' '), meant] as const] : []
    }),
  )
  if (!pairs.size) return text
  const heard = [...pairs.keys()].sort((a, b) => b.length - a.length).map(h => h.split(' ').map(escaped).join('\\s+'))
  const any = new RegExp(`(?<![\\p{L}\\p{N}_])(?:${heard.join('|')})(?![\\p{L}\\p{N}_])`, 'giu')
  return text.replace(any, m => pairs.get(m.toLowerCase().replace(/\s+/g, ' ')) ?? m)
}

export const joined = (...parts: readonly string[]): string => parts.map(p => p.trim()).filter(Boolean).join(' ')

const wordsOf = (text: string): string[] => text.split(/\s+/).filter(Boolean)
const plain = (word: string): string => word.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')

function sameWords(a: readonly string[], b: readonly string[]): [number, number][] {
  const [x, y] = [a.map(plain), b.map(plain)]
  const width = y.length + 1
  const most = new Uint32Array((x.length + 1) * width)
  for (let i = x.length - 1; i >= 0; i--)
    for (let j = y.length - 1; j >= 0; j--) most[i * width + j] = x[i] === y[j] ? most[(i + 1) * width + j + 1] + 1 : Math.max(most[(i + 1) * width + j], most[i * width + j + 1])
  const pairs: [number, number][] = []
  for (let i = 0, j = 0; i < x.length && j < y.length; )
    if (x[i] === y[j]) pairs.push([i++, j++])
    else if (most[(i + 1) * width + j] >= most[i * width + j + 1]) i++
    else j++
  return pairs
}

const SKIPPED = 3

export function withSkipped(before: string, now: string): string {
  const [old, fresh] = [wordsOf(before), wordsOf(now)]
  const out: string[] = []
  let [i, j] = [0, 0]
  for (const [a, b] of [...sameWords(old, fresh), [old.length, fresh.length]]) {
    out.push(...(a - i - (b - j) >= SKIPPED ? old.slice(i, a) : fresh.slice(j, b)), ...fresh.slice(b, b + 1))
    ;[i, j] = [a + 1, b + 1]
  }
  return out.join(' ')
}

export function splitAfter(text: string, start: string): [string, string] {
  const words = wordsOf(text)
  const last = sameWords(words, wordsOf(start)).at(-1)
  const at = last ? last[0] + 1 : 0
  return [words.slice(0, at).join(' '), words.slice(at).join(' ')]
}

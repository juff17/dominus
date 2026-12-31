export const wordsOf = (q: string): string[] => q.toLowerCase().split(/\s+/).filter(Boolean)

export function holds(q: string, texts: readonly string[]): boolean {
  const all = texts.map(t => t.toLowerCase())
  return wordsOf(q).every(w => all.some(t => t.includes(w)))
}

export type Mark = { text: string; isHit: boolean }

export function marked(text: string, words: readonly string[]): Mark[] {
  if (!words.length) return [{ text, isHit: false }]
  const lower = text.toLowerCase()
  const out: Mark[] = []
  let at = 0
  while (at < text.length) {
    const next = words.map(w => ({ w, i: lower.indexOf(w, at) })).filter(x => x.i >= 0).sort((a, b) => a.i - b.i || b.w.length - a.w.length)[0]
    if (!next) break
    if (next.i > at) out.push({ text: text.slice(at, next.i), isHit: false })
    out.push({ text: text.slice(next.i, next.i + next.w.length), isHit: true })
    at = next.i + next.w.length
  }
  if (at < text.length) out.push({ text: text.slice(at), isHit: false })
  return out
}

export const hitsIn = (text: string, q: string): Mark[] => {
  const phrase = q.trim().toLowerCase()
  return marked(text, phrase && text.toLowerCase().includes(phrase) ? [phrase] : wordsOf(q))
}

const LEAD = 12

export function fromHit(text: string, q: string): string {
  const [first, ...rest] = hitsIn(text, q)
  if (!first || first.isHit || !rest.length || first.text.length <= LEAD) return text
  const start = text.indexOf(' ', first.text.length - LEAD) + 1
  return start > 0 && start <= first.text.length ? `…${text.slice(start)}` : `…${text.slice(first.text.length)}`
}

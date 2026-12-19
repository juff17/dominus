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

import { typedPart } from '../settings/prompts.ts'

export const firstLine = (s: unknown): string =>
  String(s ?? '')
    .split('\n')
    .map(l => l.trim())
    .find(Boolean) ?? ''

export const plain = (s: unknown): string =>
  firstLine(s)
    .replace(/^#+\s+|^[-*]\s+|^>\s+/, '')
    .replace(/\*\*|__|`/g, '')

// At most n characters, the last an ellipsis when it was cut. Counted by
// code points, so an emoji or other character past U+FFFF is never cut in
// half into a lone surrogate.
export const short = (s: string, n: number): string => {
  const chars = Array.from(s)
  return chars.length > n ? `${chars.slice(0, n - 1).join('')}…` : s
}

// The line an agent's card shows for a first prompt.
export const promptLine = (s: unknown): string => firstLine(typedPart(s)) || firstLine(s)

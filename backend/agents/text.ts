import { text } from '../core/coerce.ts'
import { typedPart } from '../settings/prompts.ts'

export const firstLine = (s: unknown): string =>
  text(s)
    .split('\n')
    .map(l => l.trim())
    .find(Boolean) ?? ''

const MARKS = /^#+\s+|^[-*]\s+|^>\s+/
const EMPHASIS = /\*\*|__|`/g

export const plain = (s: unknown): string => firstLine(s).replace(MARKS, '').replace(EMPHASIS, '')

export const short = (s: string, n: number): string => {
  const chars = Array.from(s)
  return chars.length > n ? `${chars.slice(0, n - 1).join('')}…` : s
}

export const promptLine = (s: unknown): string => firstLine(typedPart(s)) || firstLine(s)

const GIST_MOST = 280

export const gist = (s: unknown, n = GIST_MOST): string =>
  short(
    text(s)
      .split('\n')
      .map(l => l.trim().replace(MARKS, ''))
      .filter(Boolean)
      .join(' ')
      .replace(EMPHASIS, ''),
    n,
  )

export const promptGist = (s: unknown): string => gist(typedPart(s)) || gist(s)

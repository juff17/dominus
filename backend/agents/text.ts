import { text } from '../core/coerce.ts'
import { withoutImagesLine } from '../core/images.ts'
import { t } from '../core/text.ts'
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

export function promptLine(s: unknown): string {
  const sent = withoutImagesLine(text(s))
  return firstLine(typedPart(sent.text)) || firstLine(sent.text) || (sent.images ? t('chat.image') : '')
}

const TITLE_MOST = 60
export const promptTitle = (s: unknown): string => short(promptLine(s), TITLE_MOST)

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

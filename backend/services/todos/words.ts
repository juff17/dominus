export const CATEGORIES = [
  { name: 'bug', short: 'bug' },
  { name: 'feature', short: 'feat' },
  { name: 'follow-up', short: 'follow' },
  { name: 'docs', short: 'docs' },
  { name: 'question', short: 'ask' },
  { name: 'other', short: 'other' },
] as const
export type CategoryName = (typeof CATEGORIES)[number]['name']
export const DEFAULT_CATEGORY: CategoryName = 'follow-up'
const ALIASES: Record<string, CategoryName> = {
  fix: 'bug',
  feat: 'feature',
  follow: 'follow-up',
  followup: 'follow-up',
  doc: 'docs',
  ask: 'question',
  q: 'question',
  misc: 'other',
}

export const TYPES = [
  { name: 'research' },
  { name: 'decide' },
  { name: 'action' },
  { name: 'review' },
  { name: 'chore' },
] as const
export type TypeName = (typeof TYPES)[number]['name']
const TYPE_ALIASES: Record<string, TypeName> = { do: 'action', act: 'action', task: 'action' }

export const HandoffWhere = { Tab: 'tab', Bg: 'bg' } as const
export type HandoffWhere = (typeof HandoffWhere)[keyof typeof HandoffWhere]

export const ItemBy = { Claude: 'claude', You: 'you' } as const
export type ItemBy = (typeof ItemBy)[keyof typeof ItemBy]
function pick<N extends string>(word: string, aliases: Record<string, N>, names: readonly { name: N }[]): N | undefined {
  if (Object.hasOwn(aliases, word)) return aliases[word]
  const matches = names.filter(c => c.name.startsWith(word))
  return matches.length === 1 ? matches[0].name : undefined
}

const wordOf = (input: unknown): string =>
  String(input ?? '')
    .trim()
    .toLowerCase()

export function category(input: unknown): CategoryName | undefined {
  const word = wordOf(input)
  return word ? pick(word, ALIASES, CATEGORIES) : undefined
}

export function taskType(input: unknown): TypeName | null | undefined {
  const word = wordOf(input)
  if (!word) return undefined
  if (word === 'none') return null
  return pick(word, TYPE_ALIASES, TYPES)
}

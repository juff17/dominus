import { PAGES, PageId } from '../../../backend/settings/pages.ts'

export const SETTINGS = 'settings'
export const NAV_PAGES = [...PAGES, { id: SETTINGS, label: 'Settings' }] as const

const OFF_BY_DEFAULT: ReadonlySet<PageId> = new Set([PageId.Hub, PageId.Session])

export type Choices = Partial<Record<PageId, boolean>>

export const choicesIn = (saved: string | null): Choices => {
  const marks = (saved ?? '').split(',')
  const choices: Choices = {}
  for (const { id } of PAGES) if (marks.includes(`+${id}`) || marks.includes(`-${id}`)) choices[id] = marks.includes(`+${id}`)
  return choices
}

export const savedAs = (choices: Choices): string => PAGES.flatMap(({ id }) => (choices[id] === undefined ? [] : [`${choices[id] ? '+' : '-'}${id}`])).join(',')

export const isShown = (choices: Choices, id: PageId | typeof SETTINGS): boolean => id === SETTINGS || (choices[id] ?? !OFF_BY_DEFAULT.has(id))

export const flipped = (choices: Choices, id: PageId): Choices => ({ ...choices, [id]: !isShown(choices, id) })

import { PAGES, type PageId } from '../../../backend/settings/pages.ts'

export const SETTINGS = 'settings'
export const NAV_PAGES = [...PAGES, { id: SETTINGS, label: 'Settings' }] as const

export const removedIn = (saved: string | null): PageId[] => {
  const ids = (saved ?? '').split(',')
  return PAGES.map(p => p.id).filter(id => ids.includes(id))
}

export const flipped = (removed: readonly PageId[], id: PageId): PageId[] => (removed.includes(id) ? removed.filter(x => x !== id) : [...removed, id])

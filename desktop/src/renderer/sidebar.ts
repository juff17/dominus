import type { PageId } from '../../../backend/settings/pages.ts'
import { changes } from './effects.ts'
import { flipped, removedIn } from './navpages.ts'

const KEY = 'dominus.sidebar'
const SHUT = 'shut'
const REMOVED_KEY = 'dominus.sidebar.removed'
const narrow = matchMedia('(max-width: 1099px)')
const told = changes()
let isWideOpen = localStorage.getItem(KEY) !== SHUT
let isCovering = false
let isEditing = false
let removed = removedIn(localStorage.getItem(REMOVED_KEY))

narrow.addEventListener('change', () => {
  isCovering = false
  isEditing = false
  told.tell()
})

export function settleSidebar(): void {
  if (!isCovering && !isEditing) return
  isCovering = false
  isEditing = false
  told.tell()
}

export function toggleSidebar(): void {
  isEditing = false
  if (narrow.matches) isCovering = !isCovering
  else {
    isWideOpen = !isWideOpen
    localStorage.setItem(KEY, isWideOpen ? 'open' : SHUT)
  }
  told.tell()
}

const isOpenNow = (): boolean => (narrow.matches ? isCovering : isWideOpen)

export function toggleEditing(): void {
  const isStarting = !isEditing
  if (isStarting && !isOpenNow()) toggleSidebar()
  isEditing = isStarting
  told.tell()
}

export function flipPage(id: PageId): void {
  removed = flipped(removed, id)
  localStorage.setItem(REMOVED_KEY, removed.join(','))
  told.tell()
}

export function useSidebar(): { isOpen: boolean; isCovering: boolean; isEditing: boolean; removed: readonly PageId[] } {
  told.useChanges()
  return { isOpen: isOpenNow(), isCovering, isEditing, removed }
}

import type { PageId } from '../../../backend/settings/pages.ts'
import { changes } from './effects.ts'
import { type Choices, choicesIn, flipped, savedAs } from './navpages.ts'

const KEY = 'dominus.sidebar'
const SHUT = 'shut'
const PAGES_KEY = 'dominus.sidebar.pages'
const narrow = matchMedia('(max-width: 1099px)')
const told = changes()
let isWideOpen = localStorage.getItem(KEY) !== SHUT
let isCovering = false
let isEditing = false
let choices = choicesIn(localStorage.getItem(PAGES_KEY))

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
  choices = flipped(choices, id)
  localStorage.setItem(PAGES_KEY, savedAs(choices))
  told.tell()
}

export function useSidebar(): { isOpen: boolean; isCovering: boolean; isEditing: boolean; choices: Choices } {
  told.useChanges()
  return { isOpen: isOpenNow(), isCovering, isEditing, choices }
}

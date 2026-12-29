import { changes } from './effects.ts'

const KEY = 'dominus.sidebar'
const SHUT = 'shut'
const narrow = matchMedia('(max-width: 1099px)')
const told = changes()
let isWideOpen = localStorage.getItem(KEY) !== SHUT
let isCovering = false

narrow.addEventListener('change', () => {
  isCovering = false
  told.tell()
})

export function closeCover(): void {
  if (!isCovering) return
  isCovering = false
  told.tell()
}

export function toggleSidebar(): void {
  if (narrow.matches) isCovering = !isCovering
  else {
    isWideOpen = !isWideOpen
    localStorage.setItem(KEY, isWideOpen ? 'open' : SHUT)
  }
  told.tell()
}

export function useSidebar(): { isOpen: boolean; isCovering: boolean } {
  told.useChanges()
  return { isOpen: narrow.matches ? isCovering : isWideOpen, isCovering }
}

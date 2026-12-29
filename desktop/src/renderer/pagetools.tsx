import type { ComponentChildren } from 'preact'
import { createPortal } from 'preact/compat'
import { changes } from './effects.ts'

const told = changes()
let slot: HTMLElement | null = null
const setSlot = (el: HTMLElement | null) => {
  slot = el
  told.tell()
}

export const ToolSlot = () => <div ref={setSlot} class="bar-tools" />

export function PageTools({ children }: { children: ComponentChildren }) {
  told.useChanges()
  return slot && createPortal(<>{children}</>, slot)
}

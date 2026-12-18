export type Step = -1 | 1

export const neighboursOf = <T extends { id: string }>(list: readonly T[], id: string): { prev?: T; next?: T } => {
  const at = list.findIndex(d => d.id === id)
  if (at === -1) return {}
  return { prev: list[at - 1], next: list[at + 1] }
}

type KeyLike = { key: string; altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; defaultPrevented: boolean; target: EventTarget | null }

const TYPING = 'input, textarea, select, [contenteditable=""], [contenteditable="true"], [role=listbox], [role=menu], [role=combobox]'

export const stepOf = (e: KeyLike): Step | null => {
  if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return null
  const step = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : null
  if (step === null) return null
  const el = e.target as { closest?: (s: string) => unknown } | null
  if (el?.closest?.(TYPING)) return null
  return step
}

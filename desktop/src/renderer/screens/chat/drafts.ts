import { type Known, agentAt } from '../../agentids.ts'
import type { Pasted } from '../../ui.tsx'

export type Draft = { text: string; images: readonly Pasted[] }
const NONE: Draft = { text: '', images: [] }
export const MOST_ABSENT = 20

export function draftStore(letGo: (images: readonly Pasted[]) => void) {
  const held = new Map<string, Draft>()
  let agents: readonly Known[] = []
  const idNow = (id: string): string => agentAt(agents, id)?.id ?? id
  const of = (id: string): Draft => held.get(idNow(id)) ?? NONE
  function change(id: string, to: (was: Draft) => Draft): void {
    const next = to(of(id))
    const now = idNow(id)
    held.delete(now)
    if (next.text || next.images.length) held.set(now, next)
  }
  return {
    of,
    change,
    follow(now: readonly Known[]): boolean {
      agents = now
      const moved = [...held].filter(([id]) => idNow(id) !== id)
      for (const [id, { text, images }] of moved) {
        held.delete(id)
        change(id, was => ({ text: [text, was.text].filter(Boolean).join('\n'), images: [...images, ...was.images] }))
      }
      const listed = new Set(now.map(a => a.id))
      const absent = [...held].filter(([id, d]) => d.images.length > 0 && !listed.has(id))
      const gone = absent.slice(0, -MOST_ABSENT)
      for (const [id, { images }] of gone) {
        held.delete(id)
        letGo(images)
      }
      return moved.length + gone.length > 0
    },
  }
}

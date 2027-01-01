import type { Pasted } from './ui.tsx'
import { keptBy } from './unsent.ts'

type Images = readonly Pasted[]
type Form<P> = { text: string; images: Images; picks: Partial<P> }

export type KeptForm<P = object> = {
  id: string
  text: () => string
  images: () => Images
  picks: () => Partial<P>
  isWritten: () => boolean
  useChanges: () => void
  type: (text: string) => void
  change: (to: (was: Images) => Images) => void
  pick: (part: Partial<P>) => void
  sent: (words: string, pictures?: Images) => void
  leave: () => void
  drop: () => void
}

type Which<P> = (picks: Partial<P>) => boolean
export function keptForms<P = object>(letGo: (images: Images) => void, loss: string, isCounted: Which<P> = () => true) {
  const starts = new Map<string, string>()
  const isWritten = (f: Form<P>, key: string): boolean => f.text.trim() !== (starts.get(key) ?? '').trim() || f.images.length > 0
  const held = keptBy<Form<P>>(loss, (f, key) => isWritten(f, key) && isCounted(f.picks))
  return {
    lastWritten: (): string | undefined => held.findLast(isWritten)?.[0],
    at(key: string, start = ''): KeptForm<P> {
      starts.set(key, start)
      const now = (): Form<P> => held.get(key) ?? { text: start, images: [], picks: {} }
      const write = (part: Partial<Form<P>>): void => held.set(key, { ...now(), ...part })
      const change = (to: (was: Images) => Images): void => write({ images: to(now().images) })
      return {
        id: `${loss} ${key}`,
        text: () => now().text,
        images: () => now().images,
        picks: () => now().picks,
        isWritten: () => isWritten(now(), key),
        useChanges: held.useChanges,
        type: text => write({ text }),
        change,
        pick: part => write({ picks: { ...now().picks, ...part } }),
        sent: (words, pictures = []) => {
          const { text, images } = now()
          letGo(images.filter(i => pictures.includes(i)))
          write({ text: text === words ? start : text, images: images.filter(i => !pictures.includes(i)) })
        },
        leave: () => {
          if (!isWritten(now(), key)) held.delete(key)
        },
        drop: () => {
          letGo(now().images)
          held.delete(key)
        },
      }
    },
  }
}

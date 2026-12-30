import { useState } from 'preact/hooks'
import { ImageFor, type Pasted, Thumbs, pastedImages } from '../ui.tsx'
import { pictures, withPasted, withoutPasted } from './approval-look.ts'

const MOST_REMOVED = 20

export type Paste = { onPaste: (e: ClipboardEvent) => void; thumbs: preact.ComponentChildren }

export function usePaste(id: string, body: () => string, setBody: (text: string) => void): Paste {
  const [pasted, setState] = useState<readonly Pasted[]>(pictures.get(id)?.added ?? [])
  const keep = (added: readonly Pasted[], removed: readonly string[] = pictures.get(id)?.removed ?? []) => {
    pictures.set(id, { added, removed })
    setState(added)
  }
  const onPaste = (e: ClipboardEvent) => {
    const box = e.currentTarget as HTMLTextAreaElement
    const at = [box.selectionStart, box.selectionEnd] as const
    void pastedImages(e, ImageFor.Comment).then(got => {
      if (!got.length) return
      const had = pictures.get(id)?.added ?? []
      const last = had.reduce((n, x) => Math.max(n, x.n), 0)
      const added = got.map((g, k) => ({ ...g, n: last + k + 1 }))
      setBody(withPasted(body(), at, added.map(a => a.path)))
      keep([...had, ...added])
    })
  }
  const remove = (n: number) => {
    const gone = pasted.find(x => x.n === n)
    if (!gone) return
    setBody(withoutPasted(body(), gone.path))
    keep(pasted.filter(x => x.n !== n), [...(pictures.get(id)?.removed ?? []), gone.path].slice(-MOST_REMOVED))
  }
  const thumbs = pasted.length > 0 && <Thumbs images={pasted} remove={remove} />
  return { onPaste, thumbs }
}

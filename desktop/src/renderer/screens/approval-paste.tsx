import { useState } from 'preact/hooks'
import { ImageFor, type Pasted, Thumbs, pastedImages } from '../ui.tsx'
import { withPasted, withoutPasted } from './approval-look.ts'

const pastedOf = new Map<string, Pasted[]>()

export const forgetPasted = (id: string): void => {
  pastedOf.delete(id)
}

export type Paste = { onPaste: (e: ClipboardEvent) => void; view: preact.ComponentChildren }

export function usePaste(id: string, body: () => string, setBody: (text: string) => void): { paste: Paste; paths: string[] } {
  const [pasted, setState] = useState<Pasted[]>(pastedOf.get(id) ?? [])
  const keep = (list: Pasted[]) => {
    pastedOf.set(id, list)
    setState(list)
  }
  const onPaste = (e: ClipboardEvent) => {
    const box = e.currentTarget as HTMLTextAreaElement
    const at = [box.selectionStart, box.selectionEnd] as const
    void pastedImages(e, ImageFor.Comment).then(got => {
      if (!got.length) return
      const had = pastedOf.get(id) ?? []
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
    keep(pasted.filter(x => x.n !== n))
  }
  const view = pasted.length ? <Thumbs images={pasted} remove={remove} /> : <span class="said">Paste a picture to attach it</span>
  return { paste: { onPaste, view }, paths: pasted.map(x => x.path) }
}

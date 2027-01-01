import type { Typer } from './terminal.tsx'

export function offerTyper(onTyper: (t: Typer | null) => void, type: Typer, againMs: number): () => void {
  let again: ReturnType<typeof setTimeout> | undefined
  let isGone = false
  const offer = () =>
    onTyper((text, o) =>
      type(text, o).catch((err: unknown) => {
        clearTimeout(again)
        if (!isGone) again = setTimeout(offer, againMs)
        throw err
      }),
    )
  offer()
  return () => {
    isGone = true
    clearTimeout(again)
    onTyper(null)
  }
}

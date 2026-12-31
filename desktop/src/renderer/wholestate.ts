import type { Reply } from './request.ts'

type Asking<S> = { ask: () => Promise<Reply<S>>; againMs: number; gaveUp: (status: number) => void }

const TRIES = 5

export async function wholeState<S>({ ask, againMs, gaveUp }: Asking<S>): Promise<S | null> {
  for (let left = TRIES; ; left--) {
    // ast-grep-ignore: await-in-loop
    const r = await ask()
    if (r.status === 200) return r.body
    if (left === 1) {
      gaveUp(r.status)
      return null
    }
    // ast-grep-ignore: await-in-loop
    await new Promise(done => setTimeout(done, againMs))
  }
}

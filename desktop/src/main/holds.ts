export type Holder = { agentId: string; win: number; isShown: boolean }
type Held = { win: number; isShown: boolean }
type Claim = { agentId: string; isShown: boolean; isForced: boolean }

export function terminalHolds(onChange: (holders: Holder[]) => void) {
  const held = new Map<string, Held>()
  const list = (): Holder[] => [...held].map(([agentId, { win, isShown }]) => ({ agentId, win, isShown }))
  return {
    list,
    holder: (agentId: string): number | undefined => held.get(agentId)?.win,
    take(win: number, { agentId, isShown, isForced }: Claim): void {
      const was = held.get(agentId)
      const isMine = was?.win === win
      if (was && !isMine && !isForced && !(isShown && !was.isShown)) return
      held.set(agentId, { win, isShown })
      if (!isMine || was.isShown !== isShown) onChange(list())
    },
    drop(win: number, agentId: string): void {
      if (held.get(agentId)?.win !== win) return
      held.delete(agentId)
      onChange(list())
    },
    dropAll(win: number): void {
      const mine = [...held].filter(([, h]) => h.win === win)
      if (!mine.length) return
      for (const [agentId] of mine) held.delete(agentId)
      onChange(list())
    },
  }
}

const REPLY_MS = 15_000
export function typeRelay() {
  const waiting = new Map<number, { win: number; done: (why: string) => void }>()
  let last = 0
  const settle = (req: number, why: string): void => {
    const w = waiting.get(req)
    if (!w) return
    waiting.delete(req)
    w.done(why)
  }
  return {
    ask(win: number, send: (req: number) => void): Promise<string> {
      const req = ++last
      return new Promise(resolve => {
        const late = setTimeout(() => settle(req, 'its window didn’t answer'), REPLY_MS)
        waiting.set(req, {
          win,
          done: why => {
            clearTimeout(late)
            resolve(why)
          },
        })
        send(req)
      })
    },
    answer(win: number, req: number, why: string): void {
      if (waiting.get(req)?.win === win) settle(req, why)
    },
    gone(win: number): void {
      for (const [req, w] of [...waiting]) if (w.win === win) settle(req, 'its window closed')
    },
  }
}

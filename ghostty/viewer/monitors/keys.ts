// How Monitors reads the tokens of one read of the keyboard, apart from the
// terminal, so tests can type into it. monitors-view.ts hands it the overlay.

import type { Mouse, Token } from '../../tui/input.ts'
import type { Effect } from '../approvals/state.ts'
import { mayClose } from '../approvals/state.ts'
import { type Act, type MonitorsState, onKey } from './state.ts'

export type KeysIo = {
  // Alt+M, and Alt+A, which may have opened it.
  closes: (key: string) => boolean
  // A click outside the frame or on its close hint.
  clickCloses: (m: Mouse) => boolean
  close: () => void
  // Closes once the panel's action is done; asked twice, closes now.
  closeWhenDone: () => void
  // A paste or Ctrl+V; true when it took the token.
  input: (tok: Token) => boolean
  act: (a: Act) => Promise<void>
  draw: () => void
}

// The panel's effects that can settle a proposal. editor posts the edit at
// once when Settings say so.
const SETTLING = new Set<Effect['do']>(['approve', 'reject', 'dismiss', 'editor'])

export function keyReader(s: MonitorsState, io: KeysIo): (toks: Token[]) => void {
  // Keys that came after one the panel acts on, held until it's done.
  let held: Token[] | null = null

  // Never while a reply is being edited in the panel, which closing would
  // throw away.
  const closing = (tok: Token): boolean =>
    (tok.key !== undefined ? io.closes(tok.key) : tok.mouse !== undefined && io.clickCloses(tok.mouse)) && (!s.panel || mayClose(s.panel.ap))

  // A close key while the panel works closes once it's done, not after the
  // keys held behind it.
  function hold(toks: Token[]): void {
    if (toks.some(closing)) io.closeWhenDone()
    held?.push(...toks.filter(tok => !closing(tok)))
  }

  function take(toks: Token[]): void {
    // Keys typed while the panel settles a proposal are dropped, all but
    // the closing ones.
    if (s.panel?.ap.busy) {
      if (toks.some(closing)) io.closeWhenDone()
      return
    }
    if (held) {
      hold(toks)
      return
    }
    for (const [i, tok] of toks.entries()) {
      if (closing(tok)) io.close()
      else if (io.input(tok) || tok.key === undefined) continue
      else {
        const next = onKey(s, tok.key)
        if (next?.do === 'approval') {
          panel(next, toks.slice(i + 1))
          return
        }
        void io.act(next)
      }
    }
    io.draw()
  }

  // A settle drops the keys after it in the same read, but a close key. Its
  // own draw shows the next proposal and counts it as seen, so a second a
  // would approve one that was never on screen when it was typed. Any other
  // action runs before the keys after it, which wait for it.
  function panel(next: Extract<Act, { do: 'approval' }>, rest: Token[]): void {
    if (SETTLING.has(next.e.do)) {
      // Started first: the settle's busy text is what a close key adds to.
      void io.act(next)
      if (rest.some(closing)) io.closeWhenDone()
      io.draw()
      return
    }
    held = []
    hold(rest)
    io.draw()
    void io.act(next).then(() => {
      const after = held ?? []
      held = null
      if (after.length) take(after)
    })
  }

  return take
}

// tmux changes the mouse mode by turning every mode off, then on again up to
// the one it wants (tty.c). xterm.js drops a drag in progress as soon as a
// mode without drags passes, and takes drags up again only on the next
// press. A drag on Claude Code (which asks for every motion) that tmux's
// copy mode takes over (drags only) would stop after its first cell, and
// the release never reach tmux, leaving it in copy mode. The burst becomes
// the one mode it ends in, which keeps the drag going.

const RESET = '\x1b[?1006l\x1b[?1000l\x1b[?1002l\x1b[?1003l'
const MODES = ['\x1b[?1000h', '\x1b[?1000h\x1b[?1002h', '\x1b[?1000h\x1b[?1002h\x1b[?1003h']
const BURSTS = MODES.flatMap(m => [RESET + m, `${RESET}\x1b[?1006h${m}`])
const LONGEST = Math.max(...BURSTS.map(b => b.length))

const MOUSE_BURST = /\x1b\[\?1006l\x1b\[\?1000l\x1b\[\?1002l\x1b\[\?1003l(\x1b\[\?1006h)?((?:\x1b\[\?100[023]h)+)/g
export const steadyMouse = (text: string): string => text.replace(MOUSE_BURST, (_, sgr: string | undefined, modes: string) => `${sgr ?? '\x1b[?1006l'}${modes.slice(-8)}`)

// Where `text` may end in a burst cut short, which the next chunk would
// finish: the index that tail starts at, else the text's length.
export function heldFrom(text: string): number {
  for (let i = Math.max(0, text.length - LONGEST); i < text.length; i++) {
    if (text[i] !== '\x1b') continue
    const tail = text.slice(i)
    if (BURSTS.some(b => b.length > tail.length && b.startsWith(tail))) return i
  }
  return text.length
}

// Hands a terminal's output on with every burst whole: one cut between two
// reads of the pty (they come about 4 KB at a time) waits for its rest, or
// `ms` for none to come.
export function mouseSteadier(write: (text: string) => void, ms = 30) {
  let held = ''
  let timer: ReturnType<typeof setTimeout> | undefined
  const flush = (): void => {
    if (timer) clearTimeout(timer)
    timer = undefined
    if (!held) return
    const text = held
    held = ''
    write(steadyMouse(text))
  }
  return {
    push(chunk: string): void {
      if (timer) clearTimeout(timer)
      timer = undefined
      const text = held + chunk
      const at = heldFrom(text)
      held = text.slice(at)
      if (at) write(steadyMouse(text.slice(0, at)))
      if (held) timer = setTimeout(flush, ms)
    },
    flush,
  }
}

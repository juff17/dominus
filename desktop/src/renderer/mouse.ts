const RESET = '\x1b[?1006l\x1b[?1000l\x1b[?1002l\x1b[?1003l'
const MODES = ['\x1b[?1000h', '\x1b[?1000h\x1b[?1002h', '\x1b[?1000h\x1b[?1002h\x1b[?1003h']
const BURSTS = MODES.flatMap(m => [RESET + m, `${RESET}\x1b[?1006h${m}`])
const LONGEST = Math.max(...BURSTS.map(b => b.length))

const MOUSE_BURST = /\x1b\[\?1006l\x1b\[\?1000l\x1b\[\?1002l\x1b\[\?1003l(\x1b\[\?1006h)?((?:\x1b\[\?100[023]h)+)/g
export const steadyMouse = (text: string): string => text.replace(MOUSE_BURST, (_, sgr: string | undefined, modes: string) => `${sgr ?? '\x1b[?1006l'}${modes.slice(-8)}`)

export function heldFrom(text: string): number {
  for (let i = Math.max(0, text.length - LONGEST); i < text.length; i++) {
    if (text[i] !== '\x1b') continue
    const tail = text.slice(i)
    if (BURSTS.some(b => b.length > tail.length && b.startsWith(tail))) return i
  }
  return text.length
}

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

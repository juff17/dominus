// A live terminal in the window: xterm drawing what pty.py runs.

import { FitAddon } from '@xterm/addon-fit'
import { Terminal } from '@xterm/xterm'
import { useEffect, useRef } from 'preact/hooks'
import { D } from '../api.ts'

const THEME = {
  background: '#0a0b0b',
  foreground: '#d9e9e3',
  cursor: '#5fcca9',
  cursorAccent: '#0a0b0b',
  selectionBackground: '#373d3c',
  black: '#373d3c',
  red: '#f2647e',
  green: '#a6e35f',
  yellow: '#e6d27c',
  blue: '#86afe2',
  magenta: '#d98bc4',
  cyan: '#5fcca9',
  white: '#bed3cc',
  brightBlack: '#61706c',
  brightRed: '#f2647e',
  brightGreen: '#a6e35f',
  brightYellow: '#e6d27c',
  brightBlue: '#86afe2',
  brightMagenta: '#d98bc4',
  brightCyan: '#5fcca9',
  brightWhite: '#a2bdb5',
}

// tmux changes the mouse mode by turning every mode off, then on again up to
// the one it wants (tty.c). xterm.js drops a drag in progress as soon as a
// mode without drags passes, and takes drags up again only on the next
// press. A drag on Claude Code (which asks for every motion) that tmux's
// copy mode takes over (drags only) would stop after its first cell, and
// the release never reach tmux, leaving it in copy mode. The burst becomes
// the one mode it ends in, which keeps the drag going.
const MOUSE_BURST = /\x1b\[\?1006l\x1b\[\?1000l\x1b\[\?1002l\x1b\[\?1003l(\x1b\[\?1006h)?((?:\x1b\[\?100[023]h)+)/g
export const steadyMouse = (text: string): string => text.replace(MOUSE_BURST, (_, sgr: string | undefined, modes: string) => `${sgr ?? '\x1b[?1006l'}${modes.slice(-8)}`)

// Unique to this page, and to any page before it a reload replaced, so a
// late word from an old terminal never lands in a new one.
const PAGE = Math.random().toString(36).slice(2, 8)
let next = 0

// argv empty runs your shell. `onExit` hears the program end.
export function Term({ argv, cwd, onExit }: { argv: string[]; cwd: string; onExit?: (code: number | null) => void }) {
  const host = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = host.current
    if (!el) return
    const id = `t${PAGE}-${++next}`
    const term = new Terminal({ theme: THEME, fontFamily: '"JetBrains Mono", ui-monospace, monospace', fontSize: 12.5, lineHeight: 1.2, cursorBlink: true, allowProposedApi: true, scrollback: 5000 })
    const fit = new FitAddon()
    term.loadAddon(fit)
    // tmux copies a selection through OSC 52, which xterm.js leaves to the
    // page: to the clipboard. A query (?) gets nothing back.
    const osc = term.parser.registerOscHandler(52, data => {
      const b64 = data.slice(data.indexOf(';') + 1)
      if (!b64 || b64 === '?') return true
      try {
        D().clipboard.write(new TextDecoder().decode(Uint8Array.from(atob(b64), c => c.charCodeAt(0))))
      } catch {
        // Not base64: nothing to copy, and the terminal goes on.
      }
      return true
    })
    // Ctrl+Shift+C copies the selection, as in a terminal: Ctrl+C is the
    // program's.
    term.attachCustomKeyEventHandler(e => {
      if (e.type === 'keydown' && e.ctrlKey && e.shiftKey && e.code === 'KeyC' && term.hasSelection()) {
        D().clipboard.write(term.getSelection())
        return false
      }
      return true
    })
    term.open(el)
    fit.fit()
    const offData = D().pty.onData((tid, text) => tid === id && term.write(steadyMouse(text)))
    const offExit = D().pty.onExit((tid, code) => {
      if (tid !== id) return
      term.write(`\r\n\x1b[2m[ended${code ? ` with ${code}` : ''}]\x1b[0m\r\n`)
      onExit?.(code)
    })
    const input = term.onData(d => D().pty.write(id, d))
    void D().pty.open(id, argv, cwd, term.cols, term.rows)
    const ro = new ResizeObserver(() => {
      fit.fit()
      D().pty.resize(id, term.cols, term.rows)
    })
    ro.observe(el)
    term.focus()
    return () => {
      ro.disconnect()
      osc.dispose()
      input.dispose()
      offData()
      offExit()
      D().pty.close(id)
      term.dispose()
    }
  }, [argv.join('\0'), cwd])
  return <div ref={host} class="term" data-testid="terminal" />
}

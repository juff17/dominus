// A live terminal in the window: xterm drawing what pty.py runs.

import { FitAddon } from '@xterm/addon-fit'
import { Terminal } from '@xterm/xterm'
import { useEffect, useRef } from 'preact/hooks'
import { D, opened } from '../api.ts'
import { mouseSteadier } from '../mouse.ts'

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

// Unique to this page, and to any page before it a reload replaced, so a
// late word from an old terminal never lands in a new one.
const PAGE = Math.random().toString(36).slice(2, 8)
let next = 0

// Types text into the program and presses Enter, as a paste: a note from
// the Changes tab. Resolves once it's sent.
export type Typer = (text: string) => Promise<void>

// How long a program that just started gets to draw before it's typed into,
// at most: text sent before it reads its keys would be lost.
const SETTLE_MS = 400
const START_MS = 8000

// argv empty runs your shell. `onExit` hears the program end. `onTyper`
// gets a Typer while the program runs, and null once it's gone. `isShown`
// false keeps it running out of sight (the Changes tab types notes into the
// agent's): it takes the keys only while shown.
export function Term({ argv, cwd, onExit, onTyper, isShown = true }: { argv: string[]; cwd: string; onExit?: (code: number | null) => void; onTyper?: (type: Typer | null) => void; isShown?: boolean }) {
  const host = useRef<HTMLDivElement>(null)
  const live = useRef<Terminal | null>(null)
  const shown = useRef(isShown)
  shown.current = isShown
  useEffect(() => {
    if (isShown && !document.querySelector('.scrim')) live.current?.focus()
    else if (!isShown && host.current?.contains(document.activeElement)) live.current?.blur()
  }, [isShown])
  useEffect(() => {
    const el = host.current
    if (!el) return
    const id = `t${PAGE}-${++next}`
    // A program's hyperlink (OSC 8) opens in the browser through the main
    // process, as every link in the app does: xterm.js's own asks with a
    // native confirm() and then opens a blank window, which is refused.
    const linkHandler = { activate: (_e: MouseEvent, uri: string) => void D().open.url(uri).then(opened) }
    const term = new Terminal({ theme: THEME, fontFamily: '"JetBrains Mono", ui-monospace, monospace', fontSize: 12.5, lineHeight: 1.2, cursorBlink: true, allowProposedApi: true, scrollback: 5000, linkHandler })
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
    live.current = term
    fit.fit()
    // tmux's mouse-mode changes go to xterm.js whole (mouse.ts).
    const steady = mouseSteadier(text => term.write(text))
    // When the program last drew: it's typed into once it has, and gone quiet.
    const born = Date.now()
    let drew = 0
    let ended = false
    const offData = D().pty.onData((tid, text) => {
      if (tid !== id) return
      drew = Date.now()
      steady.push(text)
    })
    const offExit = D().pty.onExit((tid, code) => {
      if (tid !== id) return
      ended = true
      onTyper?.(null)
      steady.flush()
      term.write(`\r\n\x1b[2m[ended${code ? ` with ${code}` : ''}]\x1b[0m\r\n`)
      onExit?.(code)
    })
    // A paste, bracketed when the program asked for that (xterm.js knows),
    // so a note of several lines arrives whole, then Enter on its own.
    const type: Typer = async text => {
      while (!ended && Date.now() - born < START_MS && (!drew || Date.now() - drew < SETTLE_MS)) await new Promise(r => setTimeout(r, 100))
      if (ended) throw new Error('its terminal ended')
      term.paste(text)
      D().pty.write(id, '\r')
    }
    onTyper?.(type)
    const input = term.onData(d => D().pty.write(id, d))
    void D().pty.open(id, argv, cwd, term.cols, term.rows)
    const ro = new ResizeObserver(() => {
      fit.fit()
      D().pty.resize(id, term.cols, term.rows)
    })
    ro.observe(el)
    // Not from under a dialog: a terminal that remounts (a restart, dominusd
    // back) would take the keys typed into it, Enter and all.
    if (shown.current && !document.querySelector('.scrim')) term.focus()
    return () => {
      live.current = null
      onTyper?.(null)
      ro.disconnect()
      osc.dispose()
      input.dispose()
      offData()
      offExit()
      steady.flush()
      D().pty.close(id)
      term.dispose()
    }
  }, [argv.join('\0'), cwd])
  return <div ref={host} class="term" data-testid="terminal" hidden={!isShown} />
}

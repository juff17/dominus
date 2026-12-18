import { FitAddon } from '@xterm/addon-fit'
import { Terminal } from '@xterm/xterm'
import { useEffect, useRef } from 'preact/hooks'
import { D, opened } from '../api.ts'
import { mouseSteadier } from '../mouse.ts'
import { backspacesFor, remembered } from '../typedblocks.ts'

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

const PAGE = Math.random().toString(36).slice(2, 8)
let next = 0

export type Typer = (text: string, o?: { isSent?: boolean }) => Promise<void>

const isTyping = (): boolean => {
  const el = document.activeElement
  return !!el?.matches('input, textarea, select, option') && !el.closest('.xterm')
}

const SETTLE_MS = 400
const START_MS = 8000

export function Term({ argv, cwd, onExit, onTyper, onTitle, isShown = true, keepsTyping = false, testId = 'terminal' }: { argv: string[]; cwd: string; onExit?: (code: number | null) => void; onTyper?: (type: Typer | null) => void; onTitle?: (title: string) => void; isShown?: boolean; keepsTyping?: boolean; testId?: string }) {
  const host = useRef<HTMLDivElement>(null)
  const titled = useRef(onTitle)
  titled.current = onTitle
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
    const linkHandler = { activate: (_e: MouseEvent, uri: string) => void D().open.url(uri).then(opened) }
    const term = new Terminal({ theme: THEME, fontFamily: '"JetBrains Mono", ui-monospace, monospace', fontSize: 12.5, lineHeight: 1.2, cursorBlink: true, allowProposedApi: true, scrollback: 5000, linkHandler })
    const fit = new FitAddon()
    term.loadAddon(fit)
    const osc = term.parser.registerOscHandler(52, data => {
      const b64 = data.slice(data.indexOf(';') + 1)
      if (!b64 || b64 === '?') return true
      try {
        D().clipboard.write(new TextDecoder().decode(Uint8Array.from(atob(b64), c => c.charCodeAt(0))))
      } catch {
      }
      return true
    })
    let blocks: string[] = []
    term.attachCustomKeyEventHandler(e => {
      if (e.type === 'keydown' && e.ctrlKey && e.shiftKey && e.code === 'KeyC' && term.hasSelection()) {
        D().clipboard.write(term.getSelection())
        return false
      }
      if (e.type === 'keydown' && e.key === 'Backspace' && !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey && blocks.length) {
        const b = term.buffer.active
        const n = backspacesFor(b.getLine(b.baseY + b.cursorY)?.translateToString(false, 0, b.cursorX) ?? '', blocks)
        if (n) {
          e.preventDefault()
          D().pty.write(id, '\x7f'.repeat(n))
          return false
        }
      }
      return true
    })
    term.open(el)
    live.current = term
    fit.fit()
    const steady = mouseSteadier(text => term.write(text))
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
    const type: Typer = async (text, { isSent = true } = {}) => {
      while (!ended && Date.now() - born < START_MS && (!drew || Date.now() - drew < SETTLE_MS)) await new Promise(r => setTimeout(r, 100))
      if (ended) throw new Error('its terminal ended')
      if (!isSent) blocks = remembered(blocks, text)
      term.paste(text)
      if (isSent) D().pty.write(id, '\r')
      else term.focus()
    }
    onTyper?.(type)
    const input = term.onData(d => D().pty.write(id, d))
    const title = term.onTitleChange(t => titled.current?.(t))
    void D().pty.open(id, argv, cwd, term.cols, term.rows)
    const ro = new ResizeObserver(() => {
      fit.fit()
      D().pty.resize(id, term.cols, term.rows)
    })
    ro.observe(el)
    if (shown.current && !document.querySelector('.scrim') && !(keepsTyping && isTyping())) term.focus()
    return () => {
      ended = true
      live.current = null
      onTyper?.(null)
      ro.disconnect()
      osc.dispose()
      input.dispose()
      title.dispose()
      offData()
      offExit()
      steady.flush()
      D().pty.close(id)
      term.dispose()
    }
  }, [argv.join('\0'), cwd])
  return <div ref={host} class="term" data-testid={testId} hidden={!isShown} />
}

import { FitAddon } from '@xterm/addon-fit'
import { Terminal } from '@xterm/xterm'
import { useEffect, useRef } from 'preact/hooks'
import { P } from '../../palette.ts'
import { D, messageOf, opened, saveSettings, say, useSetting } from '../api.ts'
import { copyAsked } from '../copyasked.ts'
import { blinkCursor } from '../cursorblink.ts'
import { mouseSteadier } from '../mouse.ts'
import { termSize, zoomOf } from '../termsize.ts'

const THEME = {
  background: P.well,
  foreground: P.text,
  cursor: P.text,
  cursorAccent: P.well,
  selectionBackground: P.gray2,
  black: P.gray2,
  red: P.red,
  green: P.green,
  yellow: P.yellow,
  blue: P.blue,
  magenta: P.violet,
  cyan: P.sky,
  white: P.gray8,
  brightBlack: P.gray4,
  brightRed: P.red,
  brightGreen: P.green,
  brightYellow: P.yellow,
  brightBlue: P.blue,
  brightMagenta: P.violet,
  brightCyan: P.sky,
  brightWhite: P.gray7,
}

const SIZE = 'general.terminalTextSize'
const textSize = termSize(
  async size => {
    const r = messageOf(await saveSettings({ [SIZE]: size }))
    return r.isOk ? '' : r.message
  },
  why => say({ isOk: false, message: `Couldn’t save the terminal text size: ${why}` }),
)

export function useTerminalTextSize(): void {
  const saved = useSetting(SIZE)
  useEffect(() => textSize.heard(saved), [saved])
}

const PAGE = Math.random().toString(36).slice(2, 8)
let next = 0

export type Typer = (text: string, o?: { isSent?: boolean }) => Promise<void>

export const isTyping = (): boolean => {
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
    const term = new Terminal({ theme: THEME, fontFamily: '"JetBrains Mono", ui-monospace, monospace', fontSize: textSize.now(), lineHeight: 1.2, cursorBlink: true, allowProposedApi: true, scrollback: 5000, linkHandler })
    const fit = new FitAddon()
    term.loadAddon(fit)
    const osc = term.parser.registerOscHandler(52, copyAsked(text => D().clipboard.write(text), opened))
    term.attachCustomKeyEventHandler(e => {
      const zoom = zoomOf(e)
      if (zoom) {
        e.preventDefault()
        if (e.type === 'keydown') textSize.zoom(zoom)
        return false
      }
      if (e.type === 'keydown' && e.ctrlKey && e.shiftKey && e.code === 'KeyC' && term.hasSelection()) {
        D().clipboard.write(term.getSelection())
        return false
      }
      return true
    })
    term.open(el)
    const stopBlinking = blinkCursor(term, el)
    live.current = term
    fit.fit()
    const steady = mouseSteadier(text => term.write(text))
    const born = performance.now()
    let drew = 0
    let ended = false
    const offData = D().pty.onData((tid, text) => {
      if (tid !== id) return
      drew = performance.now()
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
      while (!ended && performance.now() - born < START_MS && (!drew || performance.now() - drew < SETTLE_MS)) await new Promise(r => setTimeout(r, 100))
      if (ended) throw new Error('its terminal ended')
      term.paste(text)
      if (isSent) D().pty.write(id, '\r')
      else term.focus()
    }
    onTyper?.(type)
    const input = term.onData(d => D().pty.write(id, d))
    const title = term.onTitleChange(t => titled.current?.(t))
    void D().pty.open(id, argv, cwd, term.cols, term.rows)
    const refit = () => {
      fit.fit()
      D().pty.resize(id, term.cols, term.rows)
    }
    const ro = new ResizeObserver(refit)
    ro.observe(el)
    const unfollow = textSize.follow(size => {
      term.options.fontSize = size
      refit()
    })
    if (shown.current && !document.querySelector('.scrim') && !(keepsTyping && isTyping())) term.focus()
    return () => {
      ended = true
      live.current = null
      onTyper?.(null)
      ro.disconnect()
      unfollow()
      osc.dispose()
      input.dispose()
      title.dispose()
      offData()
      offExit()
      steady.flush()
      D().pty.close(id)
      stopBlinking()
      term.dispose()
    }
  }, [argv.join('\0'), cwd])
  return <div ref={host} class="term" data-testid={testId} hidden={!isShown} />
}

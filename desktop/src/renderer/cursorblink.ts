import type { Terminal } from '@xterm/xterm'

const HALF_MS = 500

type Blinking = Pick<Terminal, 'textarea' | 'onRender'> & { buffer: { active: Pick<Terminal['buffer']['active'], 'baseY' | 'cursorY' | 'viewportY'> } }

export function blinkCursor(term: Blinking, host: HTMLElement): () => void {
  const box = term.textarea
  let timer: ReturnType<typeof setTimeout> | undefined
  let isFocused = false
  const turn = (isOff: boolean) => {
    host.classList.toggle('cursor-off', isOff)
    timer = setTimeout(() => turn(!isOff), HALF_MS)
  }
  const stop = () => {
    clearTimeout(timer)
    host.classList.remove('cursor-off')
  }
  const restart = () => {
    stop()
    if (isFocused) turn(false)
  }
  const focused = (e: FocusEvent) => {
    isFocused = e.type === 'focus'
    restart()
  }
  box?.addEventListener('focus', focused)
  box?.addEventListener('blur', focused)
  const drawn = term.onRender(({ start, end }) => {
    const { baseY, cursorY, viewportY } = term.buffer.active
    const row = baseY + cursorY - viewportY
    if (row >= start && row <= end) restart()
  })
  return () => {
    stop()
    drawn.dispose()
    box?.removeEventListener('focus', focused)
    box?.removeEventListener('blur', focused)
  }
}

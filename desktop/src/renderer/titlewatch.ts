import type { Box } from './tipplace.ts'

export type Tip = { text: string; of: Box; pointerX: number | null }
type Held = { el: Element; text: string; isPointer: boolean; isDescribed: boolean }

const DELAY_MS = 400
const WARM_MS = 300
const MOVES_FOCUS = new Set(['Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End'])

export function watchTitles(show: (tip: Tip | null) => void): () => void {
  const listening = new AbortController()
  let held: Held | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  let isOpen = false
  let closedAt = Number.NEGATIVE_INFINITY
  let pointerX = 0
  let isByKeys = false
  let isPressed = false

  const close = () => {
    clearTimeout(timer)
    timer = undefined
    if (!isOpen) return
    isOpen = false
    closedAt = performance.now()
    show(null)
  }
  const open = () => {
    timer = undefined
    if (!held?.el.isConnected || !held.text.trim()) return
    isOpen = true
    show({ text: held.text, of: held.el.getBoundingClientRect(), pointerX: held.isPointer ? pointerX : null })
  }
  const arm = () => {
    clearTimeout(timer)
    timer = setTimeout(open, performance.now() - closedAt < WARM_MS ? 0 : DELAY_MS)
  }
  const take = (h: Held) => {
    h.el.setAttribute('title', '')
    if (h.isDescribed) h.el.setAttribute('aria-description', h.text)
    changed.takeRecords()
  }
  const reread = () => {
    if (!held) return
    const wasEmpty = !held.text.trim()
    held.text = held.el.getAttribute('title') ?? ''
    take(held)
    if (!held.text.trim()) close()
    else if (isOpen) open()
    else if (wasEmpty && !isPressed) arm()
  }
  const changed = new MutationObserver(reread)
  const release = () => {
    if (changed.takeRecords().length) reread()
    close()
    if (!held) return
    changed.disconnect()
    if (held.isDescribed) held.el.removeAttribute('aria-description')
    if (!held.text) held.el.removeAttribute('title')
    else if (held.el.getAttribute('title') === '') held.el.setAttribute('title', held.text)
    held = null
  }
  const hold = (el: Element | null, isPointer: boolean) => {
    if (el && el === held?.el) {
      if (!isPointer) held.isPointer = false
      if (!isPointer || !(isOpen || isPressed || timer !== undefined)) arm()
      return
    }
    release()
    isPressed = false
    const text = el?.getAttribute('title')
    if (!el || !text?.trim()) return
    held = { el, text, isPointer, isDescribed: el.getAttribute('aria-label') !== text && !el.hasAttribute('aria-description') }
    changed.observe(el, { attributeFilter: ['title'] })
    take(held)
    arm()
  }

  const on = <K extends keyof DocumentEventMap>(type: K, hear: (e: DocumentEventMap[K]) => void) => document.addEventListener(type, hear, { capture: true, passive: true, signal: listening.signal })
  const point = (e: PointerEvent) => {
    if (e.pointerType === 'touch' || e.buttons) return
    pointerX = e.clientX
    hold(e.target instanceof Element ? e.target.closest('[title]') : null, true)
  }
  on('pointermove', point)
  on('pointerover', point)
  on('pointerdown', () => {
    isByKeys = false
    isPressed = true
    close()
  })
  on('keydown', e => {
    isByKeys = MOVES_FOCUS.has(e.key)
    close()
  })
  on('focusin', e => {
    if (isByKeys && e.target instanceof Element && e.target.matches('[title]:focus-visible')) hold(e.target, false)
  })
  on('focusout', e => {
    if (held && !held.isPointer && e.target === held.el) release()
  })
  on('scroll', e => {
    if (!held || !(e.target instanceof Node && e.target.contains(held.el))) return
    if (timer !== undefined) arm()
    else close()
  })
  document.documentElement.addEventListener('pointerleave', release, { signal: listening.signal })
  window.addEventListener('blur', close, { signal: listening.signal })
  return () => {
    listening.abort()
    release()
  }
}

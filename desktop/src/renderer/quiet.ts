const CALM_MS = 2000
const TOUCHES = ['pointermove', 'pointerdown', 'wheel', 'keydown'] as const

export function quiet(): Promise<void> {
  let touchedAt = performance.now()
  const touched = () => {
    touchedAt = performance.now()
  }
  const left = () => touchedAt + CALM_MS - performance.now()
  for (const t of TOUCHES) window.addEventListener(t, touched, { capture: true, passive: true })
  return new Promise(done => {
    const look = () => {
      if (left() > 0) return void setTimeout(look, left())
      requestIdleCallback(() => {
        if (left() > 0) return look()
        for (const t of TOUCHES) window.removeEventListener(t, touched, { capture: true })
        done()
      })
    }
    look()
  })
}

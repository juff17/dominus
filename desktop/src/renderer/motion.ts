const BEAT_MS = 100
const SLOWED = new Set(['spin', 'shimmer', 'wheel-live'])

const isSlowed = (a: Animation): boolean => a instanceof CSSAnimation && SLOWED.has(a.animationName)

export function moveInSteps(): void {
  let beat: ReturnType<typeof setInterval> | undefined

  function move(): void {
    const moving = document.getAnimations().filter(isSlowed)
    const at = Math.floor(performance.now() / BEAT_MS) * BEAT_MS
    for (const a of moving) a.currentTime = at
    if (moving.length) return
    clearInterval(beat)
    beat = undefined
  }

  document.addEventListener('animationstart', e => {
    if (SLOWED.has(e.animationName)) beat ??= setInterval(move, BEAT_MS)
  })
}

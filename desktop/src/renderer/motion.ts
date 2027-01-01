const TOGETHER = new Set(['spin', 'shimmer', 'shimmer-words', 'wheel-live'])

export function moveTogether(): void {
  document.addEventListener('animationstart', e => {
    if (!TOGETHER.has(e.animationName) || !(e.target instanceof Element)) return
    for (const a of e.target.getAnimations()) a.startTime = 0
  })
}

export const prefersStill = (): boolean => window.matchMedia('(prefers-reduced-motion: reduce)').matches

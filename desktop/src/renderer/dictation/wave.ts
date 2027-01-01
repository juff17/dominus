import type { RefObject } from 'preact'
import { useRef } from 'preact/hooks'
import { changes, useDom } from '../effects.ts'
import { prefersStill } from '../motion.ts'

const QUIET_DB = -52
const LOUD_DB = -14
const STEP = 8
const TALLEST = 22
const KEPT = 160
const GLIDE_MS = 150

export const levelOf = (pcm: Int16Array): number => {
  let sum = 0
  for (const x of pcm) sum += x * x
  const db = 20 * Math.log10(Math.sqrt(sum / Math.max(1, pcm.length)) / 32_768)
  return Math.max(0, Math.min(1, (db - QUIET_DB) / (LOUD_DB - QUIET_DB)))
}

export const WAVE = { width: KEPT * STEP, height: TALLEST + 4 }

export function wavePath(levels: readonly number[]): string {
  const middle = WAVE.height / 2
  return Array.from({ length: KEPT }, (_, i) => {
    const half = Math.round(((levels[levels.length - KEPT + i] ?? 0) * TALLEST) / 2)
    return `M${i * STEP + STEP / 2} ${middle - half}v${half * 2 || 0.01}`
  }).join('')
}

export type Glide = { from: number; at: number }
export const STILL: Glide = { from: 0, at: 0 }
export const offsetAt = ({ from, at }: Glide, now: number): number => from * Math.max(0, 1 - (now - at) / GLIDE_MS)
export const withBar = (glide: Glide, now: number): Glide => ({ from: offsetAt(glide, now) + STEP, at: now })

const clock = (): number => Number(document.timeline.currentTime ?? 0)

let heard: readonly number[] = []
let glide = STILL
const waveChanges = changes()

export function hearSound(pcm: Int16Array): void {
  heard = [...heard, levelOf(pcm)].slice(-KEPT)
  glide = withBar(glide, clock())
  waveChanges.tell()
}
export function clearSound(): void {
  heard = []
  glide = STILL
  waveChanges.tell()
}
export function useWave(): { path: string; ref: RefObject<SVGSVGElement | null> } {
  const ref = useRef<SVGSVGElement>(null)
  waveChanges.useChanges()
  useDom(ref, svg => {
    if (prefersStill()) return
    const slide = svg.animate([{ transform: `translateX(${glide.from}px)` }, { transform: 'translateX(0)' }], GLIDE_MS)
    slide.startTime = glide.at
    return () => slide.cancel()
  }, [glide])
  return { path: wavePath(heard), ref }
}

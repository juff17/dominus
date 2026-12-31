import { changes } from '../effects.ts'

const QUIET_DB = -52
const LOUD_DB = -14
const PER_BATCH = 2
const STEP = 8
const TALLEST = 22
const KEPT = 160

const levelOf = (pcm: Int16Array): number => {
  let sum = 0
  for (const x of pcm) sum += x * x
  const db = 20 * Math.log10(Math.sqrt(sum / Math.max(1, pcm.length)) / 32_768)
  return Math.max(0, Math.min(1, (db - QUIET_DB) / (LOUD_DB - QUIET_DB)))
}

export function levelsOf(pcm: Int16Array): number[] {
  const size = Math.ceil(pcm.length / PER_BATCH)
  return Array.from({ length: PER_BATCH }, (_, i) => levelOf(pcm.subarray(i * size, (i + 1) * size)))
}

export const WAVE = { width: KEPT * STEP, height: TALLEST + 4 }

export function wavePath(levels: readonly number[]): string {
  const middle = WAVE.height / 2
  return Array.from({ length: KEPT }, (_, i) => {
    const half = Math.round(((levels[levels.length - KEPT + i] ?? 0) * TALLEST) / 2)
    return `M${i * STEP + STEP / 2} ${middle - half}v${half * 2 || 0.01}`
  }).join('')
}

let heard: readonly number[] = []
const waveChanges = changes()

export function hearSound(pcm: Int16Array): void {
  heard = [...heard, ...levelsOf(pcm)].slice(-KEPT)
  waveChanges.tell()
}
export function clearSound(): void {
  heard = []
  waveChanges.tell()
}
export function useSound(): readonly number[] {
  waveChanges.useChanges()
  return heard
}

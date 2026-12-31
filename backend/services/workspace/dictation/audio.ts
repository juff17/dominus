export const SAMPLE_RATE = 16_000
const BYTES = 2
const FULL_SCALE = 32_700
const WINDOW = Math.round(SAMPLE_RATE * 0.3)
const HOP = Math.round(SAMPLE_RATE * 0.025)

export const bytesIn = (seconds: number): number => Math.round(seconds * SAMPLE_RATE) * BYTES
export const secondsOf = (bytes: number): number => bytes / BYTES / SAMPLE_RATE

export function samplesOf(pcm: Uint8Array, leadIn = 0): Float32Array {
  const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength)
  const out = new Float32Array(leadIn + Math.floor(pcm.byteLength / BYTES))
  for (let i = leadIn; i < out.length; i++) out[i] = view.getInt16((i - leadIn) * BYTES, true) / 32_768
  return out
}

export function clippedIn(pcm: Uint8Array): number {
  let n = 0
  for (const x of samplesOf(pcm)) if (Math.abs(x) * 32_768 >= FULL_SCALE) n++
  return n
}

export function quietestCut(pcm: Uint8Array, fromBytes: number, toBytes: number): number {
  const x = samplesOf(pcm.subarray(fromBytes, toBytes))
  let best = x.length
  let lowest = Infinity
  for (let at = 0; at + WINDOW <= x.length; at += HOP) {
    let energy = 0
    for (let i = at; i < at + WINDOW; i++) energy += x[i] * x[i]
    if (energy < lowest) {
      lowest = energy
      best = at + WINDOW / 2
    }
  }
  return fromBytes + best * BYTES
}

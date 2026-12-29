const FULL = 113
const LEAST = 76
const ADD = 32
const LIST = 64

export type Fit = { first: number; count: number; isTight: boolean }

export function fitTabs(of: number, at: number, first: number, width: number): Fit {
  const room = width - ADD
  if (!width || of * FULL <= room) return { first: 0, count: of, isTight: false }
  const count = Math.min(of, 1 + Math.max(0, Math.floor((room - LIST - FULL) / LEAST)))
  const holdsShown = Math.min(Math.max(first, at - count + 1), Math.max(at, 0))
  return { first: Math.max(0, Math.min(holdsShown, of - count)), count, isTight: true }
}

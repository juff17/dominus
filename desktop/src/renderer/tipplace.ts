export type Box = { left: number; top: number; width: number; height: number }
export type Size = { width: number; height: number }

const GAP = 6
const EDGE = 8
const WIDE = 240

export function placeTip(of: Box, pointerX: number | null, tip: Size, room: Size): { left: number; top: number } {
  const middle = of.width > WIDE && pointerX !== null ? pointerX : of.left + of.width / 2
  const left = Math.max(EDGE, Math.min(middle - tip.width / 2, room.width - tip.width - EDGE))
  const below = of.top + of.height + GAP
  const above = of.top - GAP - tip.height
  const isBelow = below + tip.height + EDGE <= room.height || above < EDGE
  return { left: Math.round(left), top: Math.round(isBelow ? Math.max(EDGE, Math.min(below, room.height - tip.height - EDGE)) : above) }
}

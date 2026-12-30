import type { Input, Size } from '../../../backend/services/browser/input.ts'

export const MIN_WIDTH = 1024

export function sizeFor(width: number, height: number, pixelWidth: number, pixelHeight: number): Size | null {
  if (width < 1 || height < 1) return null
  const layout = Math.max(MIN_WIDTH, Math.round(width))
  return { width: layout, height: Math.round((height * layout) / width), pixelWidth: Math.round(pixelWidth), pixelHeight: Math.round(pixelHeight) }
}

type Box = { width: number; height: number }

export function pagePoint(x: number, y: number, box: Box, page: Box): { x: number; y: number } | null {
  if (!page.width || !page.height || !box.width || !box.height) return null
  const scale = Math.min(box.width / page.width, box.height / page.height)
  const at = { x: x / scale, y: y / scale }
  return at.x <= page.width && at.y <= page.height ? at : null
}

type Held = { altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }

export const modifiersOf = (e: Held): number => (e.altKey ? 1 : 0) | (e.ctrlKey ? 2 : 0) | (e.metaKey ? 4 : 0) | (e.shiftKey ? 8 : 0)

const isMove = (i: Input): boolean => i.type === 'mouse' && i.event === 'mouseMoved'
const isWheel = (i: Input): boolean => i.type === 'mouse' && i.event === 'mouseWheel'

export function queued(waiting: readonly Input[], next: Input): Input[] {
  const last = waiting.at(-1)
  if (!last) return [next]
  if ((isMove(last) && isMove(next)) || (last.type === 'size' && next.type === 'size')) return [...waiting.slice(0, -1), next]
  if (isWheel(last) && isWheel(next) && last.type === 'mouse' && next.type === 'mouse') return [...waiting.slice(0, -1), { ...next, deltaX: last.deltaX + next.deltaX, deltaY: last.deltaY + next.deltaY }]
  return [...waiting, next]
}

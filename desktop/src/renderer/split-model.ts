export const Fold = { None: 'none', Top: 'top', Bottom: 'bottom' } as const
export type Fold = (typeof Fold)[keyof typeof Fold]
export type Split = { share: number; fold: Fold }

export const EVEN = 0.45
export const MIN_TOP = 96
export const MIN_BOTTOM = 140
const STEP = 24
const MAX_GAP = 48

export function splitAt(y: number, room: number, was: Split): Split {
  if (room <= 0) return was
  if (y < MIN_TOP / 2) return { ...was, fold: Fold.Top }
  if (room - y < MIN_BOTTOM / 2) return { ...was, fold: Fold.Bottom }
  if (room < MIN_TOP + MIN_BOTTOM) return { share: EVEN, fold: Fold.None }
  return { share: Math.min(room - MIN_BOTTOM, Math.max(MIN_TOP, y)) / room, fold: Fold.None }
}

export function stepped(dir: -1 | 1, room: number, was: Split): Split {
  if (was.fold === Fold.None) return splitAt(was.share * room + dir * STEP, room, was)
  const isOpening = was.fold === Fold.Top ? dir > 0 : dir < 0
  return isOpening ? { ...was, fold: Fold.None } : was
}

export function savedShare<T>(text: string | null, start: T): number | T {
  const share = Number(text)
  return share > 0 && share < 1 ? share : start
}

export const percentOf = ({ share, fold }: Split): number => (fold === Fold.Top ? 0 : fold === Fold.Bottom ? 100 : Math.round(share * 100))

export function wholeHeight(bottoms: readonly number[], room: number): number {
  const last = bottoms.filter(b => b <= room).at(-1)
  return last === undefined || last === bottoms.at(-1) || room - last > MAX_GAP ? room : last
}

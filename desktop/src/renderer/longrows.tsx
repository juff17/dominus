import { memo } from 'preact/compat'
import { useMemo, useRef, useState } from 'preact/hooks'
import { DiffRows, type DrawRows } from './diffview.tsx'
import { RowKind } from './diffrows.ts'
import { useDom } from './effects.ts'
import { type Block, SHORT_ROWS, blockAt, blockText, blocksOf, guessHeight } from './rowblocks.ts'

const NEAR_PX = 600
const FIRST: readonly number[] = [0, 1]
const INLINE_GUTTER_PX = 96
const SPLIT_GUTTER_PX = 55

function useColumns(box: { current: HTMLElement | null }, isSplit: boolean): number {
  const [cols, setCols] = useState(0)
  useDom(
    box,
    el => {
      const pen = document.createElement('canvas').getContext('2d')
      if (!pen) return
      const ro = new ResizeObserver(() => {
        if (!el.clientWidth) return
        pen.font = getComputedStyle(el).font
        const width = isSplit ? el.clientWidth / 2 - SPLIT_GUTTER_PX : el.clientWidth - INLINE_GUTTER_PX
        setCols(Math.max(1, Math.floor(width / pen.measureText('0').width)))
      })
      ro.observe(el)
      return () => ro.disconnect()
    },
    [isSplit],
  )
  return cols
}

function isInUse(el: Element | null | undefined): boolean {
  if (!el) return false
  const at = getSelection()
  return [document.activeElement, at?.anchorNode, at?.focusNode].some(x => x && el.contains(x))
}

const Away = memo(({ rows, from, to, px }: Pick<DrawRows, 'rows'> & Block & { px: number }) => (
  <div class="cd-away" style={{ height: `${px}px` }}>
    {blockText(rows, { from, to })}
  </div>
))

const Drawn = memo(DiffRows)

export function LongRows({ scroller, held, ...draw }: DrawRows & { scroller: HTMLElement | null; held: readonly number[] }) {
  const { rows } = draw
  const box = useRef<HTMLDivElement>(null)
  const blocks = useMemo(() => blocksOf(rows.length), [rows.length])
  const isShort = rows.length <= SHORT_ROWS
  const cols = useColumns(box, rows.some(r => r.kind === RowKind.Pair))
  const heights = useMemo(() => new Map<number, number>(), [rows, cols])
  const known = useRef(heights)
  known.current = heights
  const near = useRef<ReadonlySet<number>>(new Set(FIRST))
  if (isShort) near.current = new Set(blocks.keys())
  const [inUse, setInUse] = useState<ReadonlySet<number>>(near.current)
  useDom(
    box,
    el => {
      if (isShort || !scroller) return
      const io = new IntersectionObserver(
        entries => {
          const now = new Set(near.current)
          for (const { target, isIntersecting, boundingClientRect: at } of entries) {
            if (!at.width) continue
            const k = Number((target as HTMLElement).dataset.block)
            if (isIntersecting) now.add(k)
            else if (now.delete(k)) known.current.set(k, at.height)
          }
          near.current = now
          setInUse(was => new Set([...now, ...[...was].filter(k => isInUse(el.children[k]))]))
        },
        { root: scroller, rootMargin: `${NEAR_PX}px 0px` },
      )
      for (const block of el.children) io.observe(block)
      return () => io.disconnect()
    },
    [scroller, isShort, blocks],
  )
  const kept = new Set(held.map(blockAt))
  return (
    <div ref={box}>
      {blocks.map(({ from, to }, k) => (
        <div key={k} data-block={k}>
          {isShort || inUse.has(k) || kept.has(k) ? <Drawn {...draw} from={from} to={to} /> : <Away rows={rows} from={from} to={to} px={heights.get(k) ?? guessHeight(rows, { from, to }, cols)} />}
        </div>
      ))}
    </div>
  )
}

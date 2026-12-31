import type { ComponentChildren } from 'preact'
import { memo } from 'preact/compat'
import { useMemo, useRef, useState } from 'preact/hooks'
import { DiffRows, type DrawRows } from './diffview.tsx'
import { RowKind } from './diffrows.ts'
import { useDom } from './effects.ts'
import { type Block, SHORT_ROWS, type Span, blockText, blocksOf, guessHeight } from './rowblocks.ts'

const NEAR_PX = 600
const FIRST_BLOCKS = 2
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

function copyLines(e: ClipboardEvent): void {
  const at = getSelection()
  const range = at?.rangeCount ? at.getRangeAt(0) : null
  if (!(e.currentTarget instanceof Element) || !range || !e.currentTarget.contains(range.commonAncestorContainer)) return
  const lines = [...range.cloneContents().querySelectorAll('.cd-t, .cd-hunk, .cd-away')]
  if (!lines.length) return
  e.preventDefault()
  e.clipboardData?.setData('text/plain', lines.map(x => x.textContent).join('\n'))
}

const Away = memo(({ text, px }: { text: string; px: number }) => (
  <div class="cd-away" style={{ height: `${px}px` }}>
    {text}
  </div>
))

const Drawn = memo(DiffRows)

type Props = Omit<DrawRows, 'keys'> & { scroller: HTMLElement | null; held: readonly number[]; note: { row: number; form: ComponentChildren } | null }
export function LongRows({ scroller, held, note, ...draw }: Props) {
  const { rows } = draw
  const box = useRef<HTMLDivElement>(null)
  const { blocks, keys, texts } = useMemo(() => {
    const cut = blocksOf(rows)
    return { ...cut, texts: new Map(cut.blocks.map(b => [b.key, blockText(rows, b)])) }
  }, [rows])
  const isShort = rows.length <= SHORT_ROWS
  const cols = useColumns(box, rows.some(r => r.kind === RowKind.Pair))
  const heights = useRef(new Map<string, { text: string; cols: number; px: number }>())
  const near = useRef<ReadonlySet<string>>(new Set(blocks.slice(0, FIRST_BLOCKS).map(b => b.key)))
  if (isShort) near.current = new Set(blocks.map(b => b.key))
  const [inUse, setInUse] = useState<ReadonlySet<string>>(near.current)
  const holds = ({ from, to }: Span, row: number) => row >= from && row < to
  const noteKey = note && blocks.find(b => holds(b, note.row))?.key
  const now = useRef({ texts, cols, noteKey })
  now.current = { texts, cols, noteKey }
  useDom(
    box,
    el => {
      if (isShort || !scroller) return
      const parts = () => [...el.children].flatMap(x => (x instanceof HTMLElement && x.dataset.block ? [[x.dataset.block, x] as const] : []))
      const io = new IntersectionObserver(
        entries => {
          const seen = new Set(near.current)
          for (const { target, isIntersecting, boundingClientRect: at } of entries) {
            const key = target instanceof HTMLElement && target.dataset.block
            if (!at.width || !key) continue
            if (isIntersecting) seen.add(key)
            else if (seen.delete(key) && key !== now.current.noteKey) heights.current.set(key, { text: now.current.texts.get(key) ?? '', cols: now.current.cols, px: at.height })
          }
          near.current = seen
          const used = parts().flatMap(([key, x]) => (isInUse(x) ? [key] : []))
          setInUse(was => new Set([...seen, ...used.filter(key => was.has(key))]))
        },
        { root: scroller, rootMargin: `${NEAR_PX}px 0px` },
      )
      for (const [, x] of parts()) io.observe(x)
      return () => io.disconnect()
    },
    [scroller, isShort, blocks],
  )
  const away = (b: Block) => {
    const text = texts.get(b.key) ?? ''
    const was = heights.current.get(b.key)
    return <Away text={text} px={was?.text === text && was.cols === cols ? was.px : guessHeight(rows, b, cols)} />
  }
  return (
    <div ref={box} onCopy={copyLines}>
      {blocks.flatMap(b => {
        const { key, from, to } = b
        const drawn = (span: Span) => <Drawn {...draw} keys={keys} from={span.from} to={span.to} />
        if (!note || key !== noteKey)
          return (
            <div key={key} data-block={key}>
              {isShort || inUse.has(key) || held.some(row => holds(b, row)) ? drawn(b) : away(b)}
            </div>
          )
        return [
          <div key={key} data-block={key}>
            {drawn({ from, to: note.row + 1 })}
          </div>,
          <div key="note">{note.form}</div>,
          <div key={`${key} rest`}>{drawn({ from: note.row + 1, to })}</div>,
        ]
      })}
    </div>
  )
}

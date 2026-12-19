import { useState } from 'preact/hooks'
import { act, enc } from '../api.ts'

type Movable<L extends string> = { key: string; lane: L; column: string; isMoving: boolean }
type Drag<L extends string> = { key: string; lane: L; column: string }

export function useTicketMoves<L extends string>(reload: () => void) {
  const [drag, setDrag] = useState<Drag<L> | null>(null)
  const [over, setOver] = useState('')
  const [placed, setPlaced] = useState<Record<string, string>>({})
  const columnOf = (t: Movable<L>) => placed[t.key] ?? t.column
  const isMoving = (t: Movable<L>) => t.isMoving || t.key in placed
  const takes = (lane: L, column: string) => !!drag && drag.lane === lane && drag.column !== column
  const spotOf = (lane: L, column: string) => `${lane}:${column}`
  const end = () => {
    setDrag(null)
    setOver('')
  }
  const drop = (d: Drag<L>, column: string) => {
    setPlaced(p => ({ ...p, [d.key]: column }))
    void act('POST', `/v1/tickets/${enc(d.key)}/move`, { columnId: column }).finally(() => {
      setPlaced(p => {
        const rest = { ...p }
        delete rest[d.key]
        return rest
      })
      reload()
    })
  }
  return {
    columnOf,
    isMoving,
    isOver: (lane: L, column: string) => over === spotOf(lane, column),
    cardProps: (t: Movable<L>) => ({
      draggable: !isMoving(t),
      onDragStart: (e: DragEvent) => {
        e.dataTransfer?.setData('text/plain', t.key)
        if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move'
        setDrag({ key: t.key, lane: t.lane, column: columnOf(t) })
      },
      onDragEnd: end,
    }),
    columnProps: (lane: L, column: string) => ({
      onDragOver: (e: DragEvent) => {
        if (!takes(lane, column)) return
        e.preventDefault()
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'move'
        if (over !== spotOf(lane, column)) setOver(spotOf(lane, column))
      },
      onDragLeave: (e: DragEvent) => {
        if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node | null) && over === spotOf(lane, column)) setOver('')
      },
      onDrop: (e: DragEvent) => {
        e.preventDefault()
        const d = drag
        end()
        if (d && takes(lane, column)) drop(d, column)
      },
    }),
  }
}

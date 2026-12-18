import { type Block, type Inline, type Item, blocks } from './markdown.ts'

export const Mark = { Add: 'add', Del: 'del' } as const
export type Mark = (typeof Mark)[keyof typeof Mark]
type Table = Extract<Block, { t: 'table' }>
type Single = Exclude<Block, { t: 'list' } | { t: 'table' }>
export type MarkedItem = Item & { mark?: Mark }
export type MarkedRow = { cells: Inline[][]; isHead: boolean; mark?: Mark }
export type MarkedBlock = (Single & { mark?: Mark }) | { t: 'list'; items: MarkedItem[] } | { t: 'table'; rows: MarkedRow[] }
export type Diff = { blocks: MarkedBlock[]; added: number; removed: number }

type Unit = { key: string; group: number } & ({ t: 'block'; block: Single } | { t: 'item'; item: Item } | { t: 'row'; row: MarkedRow })
type Groups = { was?: number; now?: number }
type Step = { unit: Unit; mark?: Mark; groups: Groups }

const rowsOf = (b: Table): MarkedRow[] => [...(b.head ? [{ cells: b.head, isHead: true }] : []), ...b.rows.map(cells => ({ cells, isHead: false }))]

function unitsOf(markdown: string): Unit[] {
  return blocks(markdown).flatMap((b, group): Unit[] => {
    if (b.t === 'list') return b.items.map(item => ({ t: 'item', item, group, key: `item ${JSON.stringify(item)}` }))
    if (b.t === 'table') return rowsOf(b).map(row => ({ t: 'row', row, group, key: `row ${JSON.stringify(row)}` }))
    return [{ t: 'block', block: b, group, key: `block ${JSON.stringify(b)}` }]
  })
}

function stepsOf(was: readonly Unit[], now: readonly Unit[]): Step[] {
  let start = 0
  while (start < was.length && start < now.length && was[start].key === now[start].key) start++
  const a = was.slice(start)
  const b = now.slice(start)
  const common = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0))
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) common[i][j] = a[i].key === b[j].key ? common[i + 1][j + 1] + 1 : Math.max(common[i + 1][j], common[i][j + 1])
  const steps: Step[] = now.slice(0, start).map((unit, k) => ({ unit, groups: { was: was[k].group, now: unit.group } }))
  let i = 0
  let j = 0
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i].key === b[j].key) {
      steps.push({ unit: b[j], groups: { was: a[i].group, now: b[j].group } })
      i++
      j++
    } else if (i < a.length && (j === b.length || common[i + 1][j] >= common[i][j + 1])) steps.push({ unit: a[i], mark: Mark.Del, groups: { was: a[i++].group } })
    else steps.push({ unit: b[j], mark: Mark.Add, groups: { now: b[j++].group } })
  }
  return steps
}

const isIn = (s: Step, kept?: Step): boolean => (s.mark === Mark.Del ? s.groups.was === kept?.groups.was : s.groups.now === kept?.groups.now)

function inOrder(steps: readonly Step[]): Step[] {
  const out: Step[] = []
  for (let i = 0; i < steps.length; ) {
    if (!steps[i].mark) {
      out.push(steps[i++])
      continue
    }
    const before = steps[i - 1]
    let end = i
    while (end < steps.length && steps[end].mark) end++
    const after = steps[end]
    const placeOf = (s: Step) => (isIn(s, before) ? 0 : isIn(s, after) ? 4 : 2) + (s.mark === Mark.Del ? 0 : 1)
    out.push(...steps.slice(i, end).sort((a, b) => placeOf(a) - placeOf(b)))
    i = end
  }
  return out
}

export function diffMarkdown(was: string, now: string): Diff {
  const steps = inOrder(stepsOf(unitsOf(was), unitsOf(now)))
  const out: MarkedBlock[] = []
  let open: Groups = {}
  for (const { unit, mark, groups } of steps) {
    const side = mark === Mark.Del ? 'was' : 'now'
    const last = out.at(-1)
    const isSame = open[side] === undefined || open[side] === unit.group
    if (unit.t === 'item' && last?.t === 'list' && isSame) last.items.push({ ...unit.item, mark })
    else if (unit.t === 'row' && last?.t === 'table' && isSame) last.rows.push({ ...unit.row, mark })
    else {
      open = {}
      out.push(unit.t === 'item' ? { t: 'list', items: [{ ...unit.item, mark }] } : unit.t === 'row' ? { t: 'table', rows: [{ ...unit.row, mark }] } : { ...unit.block, mark })
    }
    open = { ...open, ...groups }
  }
  const count = (mark: Mark) => steps.filter(s => s.mark === mark).length
  return { blocks: out, added: count(Mark.Add), removed: count(Mark.Del) }
}

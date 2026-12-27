import { Arrow, Grid, type Layout, MAX_WIDGETS, START, WIDGETS, type WidgetType, addWidget, editLayout, normalize, nudge, removeWidget } from '../backend/services/hub/layout.ts'
import { fc } from './property.ts'

const TYPES = Object.keys(WIDGETS) as WidgetType[]
const REPEATED = TYPES.filter(type => !WIDGETS[type].isOne)

export const grid = fc.constantFrom(Grid.Wide, Grid.Narrow)
const cell = fc.integer({ min: -4, max: 40 })

const savedWith = (n: fc.Arbitrary<number>) => {
  const place = fc.record({ x: n, y: n, w: n, h: n })
  const widget = fc.record(
    {
      id: fc.string({ unit: fc.constantFrom('a', 'b', 'c', 'd', '1'), minLength: 1, maxLength: 3 }),
      type: fc.constantFrom(...TYPES, 'from-a-newer-version'),
      wide: place,
      narrow: place,
      option: fc.constantFrom('all', 'mine', '../x'),
      span: fc.constantFrom('5m', 'junk'),
    },
    { requiredKeys: ['id', 'type', 'wide'] },
  )
  return fc.record({ version: fc.constant(1), widgets: fc.array(widget, { maxLength: MAX_WIDGETS + 5 }) })
}

export const savedFile = savedWith(fc.oneof({ weight: 9, arbitrary: cell }, { weight: 1, arbitrary: fc.maxSafeInteger() }))

type Edit = (layout: Layout, id: string) => Layout
const place = fc.oneof(fc.record({ x: cell, y: cell }), fc.record({ w: cell, h: cell }))
const named = (name: string, run: Edit): { run: Edit; [fc.toStringMethod]: () => string } => ({ run, [fc.toStringMethod]: () => name })

const edit = fc.oneof(
  fc.constantFrom(...REPEATED).map(type => named(`add ${type}`, layout => (layout.widgets.length < MAX_WIDGETS ? addWidget(layout, type) : layout))),
  fc.constant(named('remove', removeWidget)),
  fc.tuple(grid, place).map(([on, to]) => named(`change on ${on} to ${JSON.stringify(to)}`, (layout, id) => editLayout(layout, on, id, to))),
  fc.tuple(grid, fc.constantFrom(...Object.values(Arrow)), fc.boolean()).map(([on, arrow, isResize]) => named(`${isResize ? 'resize' : 'move'} by ${arrow} on ${on}`, (layout, id) => nudge(layout, on, id, arrow, isResize))),
)

const start = fc.oneof(fc.constant(START), savedWith(cell).map(raw => normalize(raw) ?? START))

export const editedLayout = fc
  .tuple(start, fc.array(fc.tuple(fc.nat(MAX_WIDGETS), edit), { maxLength: 12 }))
  .map(([from, edits]) => edits.reduce((layout, [at, { run }]) => run(layout, layout.widgets[at % layout.widgets.length]?.id ?? ''), from))

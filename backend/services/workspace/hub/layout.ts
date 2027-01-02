import { PlaceError, isReadable, parsePlace, textOf } from '../../../core/log-place.ts'

export const WidgetType = {
  Board: 'board',
  Sessions: 'sessions',
  Terminal: 'terminal',
  Console: 'console',
  Approvals: 'approvals',
  Notes: 'notes',
  Prs: 'prs',
  Pipelines: 'pipelines',
  Monitors: 'monitors',
  Tickets: 'tickets',
  TicketBoard: 'ticket-board',
  Drafts: 'drafts',
  Todo: 'todo',
  LogWatchers: 'log-watchers',
  LogTail: 'log-tail',
  Outside: 'outside',
  Diagrams: 'diagrams',
  Automations: 'automations',
} as const
export type WidgetType = (typeof WidgetType)[keyof typeof WidgetType]

export const WidgetGroup = { Agents: 'Agents', Waiting: 'Waiting for you', Code: 'Code', Planning: 'Planning', Logs: 'Logs', Activity: 'Activity' } as const
export type WidgetGroup = (typeof WidgetGroup)[keyof typeof WidgetGroup]

export const Pick = { Session: 'session', Service: 'service' } as const
type Pick = (typeof Pick)[keyof typeof Pick]

export const BoardIdle = { Auto: 'auto', Off: 'off' } as const
export const SessionsShow = { All: 'all', Live: 'live', Needs: 'needs' } as const
export const PrsShow = { All: 'all', Mine: 'mine', Review: 'review' } as const
export const PipelinesShow = { All: 'all', Hot: 'hot' } as const
export const MonitorsShow = { All: 'all', Needs: 'needs' } as const
export const TicketsShow = { All: 'all', Mine: 'mine', Free: 'free' } as const
export const TicketBoardShow = { All: 'all', Mine: 'mine', Unassigned: 'unassigned' } as const
export const TerminalSession = { Waiting: 'waiting' } as const
export const LogSpan = { Min1: '1m', Min5: '5m', Min15: '15m', Min30: '30m', Hour1: '1h', Hours4: '4h', Day1: '1d' } as const
export type LogSpan = (typeof LogSpan)[keyof typeof LogSpan]
const OutsideShow = { All: 'all', Ci: 'ci', Git: 'git', Jira: 'jira', Logs: 'logs' } as const

type Size = readonly [number, number]
type Choice = { readonly id: string; readonly name: string }
type WidgetOption = { readonly name: string; readonly choices: readonly Choice[]; readonly pick?: Pick }
export type WidgetKind = {
  readonly type: WidgetType
  readonly name: string
  readonly group: WidgetGroup
  readonly say: string
  readonly min: Size
  readonly def: Size
  readonly max: Size
  readonly option?: WidgetOption
  readonly spans?: readonly Choice[]
  readonly isOne?: boolean
  readonly waitsFor?: string
}

const choices = (...pairs: [string, string][]): Choice[] => pairs.map(([id, name]) => ({ id, name }))

export const WIDGETS = {
  board: { type: 'board', name: 'Board', group: 'Agents', say: 'Sessions as cards in lanes', min: [8, 7], def: [8, 12], max: [18, 24], option: { name: 'Idle lane', choices: choices([BoardIdle.Auto, 'When it fits'], [BoardIdle.Off, 'Never']) } },
  sessions: { type: 'sessions', name: 'Sessions', group: 'Agents', say: 'Every session in one list', min: [4, 4], def: [5, 12], max: [9, 24], option: { name: 'Show', choices: choices([SessionsShow.All, 'All'], [SessionsShow.Live, 'Needs you and working'], [SessionsShow.Needs, 'Needs you']) } },
  terminal: { type: 'terminal', name: 'Terminal', group: 'Agents', say: 'One session, live', min: [6, 8], def: [8, 14], max: [18, 30], option: { name: 'Session', choices: choices([TerminalSession.Waiting, 'The one waiting longest']), pick: Pick.Session } },
  console: { type: 'console', name: 'Console', group: 'Agents', say: 'Talk or type to the hub', min: [6, 6], def: [8, 10], max: [18, 24], isOne: true, waitsFor: 'a hub session that’s always there' },
  approvals: { type: 'approvals', name: 'Approvals', group: 'Waiting for you', say: 'What agents want to send out', min: [4, 4], def: [5, 8], max: [9, 20] },
  notes: { type: 'notes', name: 'Notes', group: 'Waiting for you', say: 'What agents told you', min: [4, 4], def: [5, 5], max: [8, 14] },
  prs: { type: 'prs', name: 'PRs', group: 'Code', say: 'Yours, and the ones you review', min: [4, 4], def: [5, 9], max: [10, 24], option: { name: 'Show', choices: choices([PrsShow.All, 'All'], [PrsShow.Mine, 'Mine'], [PrsShow.Review, 'To review']) } },
  pipelines: { type: 'pipelines', name: 'Pipelines', group: 'Code', say: 'Stages, and what waits', min: [4, 4], def: [5, 7], max: [9, 20], option: { name: 'Show', choices: choices([PipelinesShow.All, 'All'], [PipelinesShow.Hot, 'Waiting or broken']) } },
  monitors: { type: 'monitors', name: 'Monitors', group: 'Code', say: 'What your watchers saw last', min: [4, 4], def: [5, 7], max: [9, 20], option: { name: 'Show', choices: choices([MonitorsShow.All, 'All'], [MonitorsShow.Needs, 'Needs you']) } },
  tickets: { type: 'tickets', name: 'Tickets', group: 'Planning', say: 'Your tickets in a list, and who works on what', min: [4, 4], def: [5, 10], max: [10, 24], option: { name: 'Show', choices: choices([TicketsShow.All, 'All'], [TicketsShow.Mine, 'Mine'], [TicketsShow.Free, 'Nobody on it']) } },
  'ticket-board': { type: 'ticket-board', name: 'Ticket board', group: 'Planning', say: 'Your Jira board in columns', min: [6, 6], def: [8, 12], max: [18, 30], option: { name: 'Show', choices: choices([TicketBoardShow.All, 'All'], [TicketBoardShow.Mine, 'Mine'], [TicketBoardShow.Unassigned, 'Unassigned']) } },
  drafts: { type: 'drafts', name: 'Drafts', group: 'Planning', say: 'Ticket drafts agents write', min: [4, 4], def: [5, 5], max: [8, 14] },
  todo: { type: 'todo', name: 'Todo', group: 'Planning', say: 'Your list, across repos', min: [4, 4], def: [5, 6], max: [8, 24] },
  'log-watchers': { type: 'log-watchers', name: 'Log watchers', group: 'Logs', say: 'What each one found last', min: [4, 4], def: [5, 7], max: [10, 20] },
  'log-tail': { type: 'log-tail', name: 'Log tail', group: 'Logs', say: 'One service, line by line', min: [6, 6], def: [8, 10], max: [18, 30], option: { name: 'Service', choices: [], pick: Pick.Service }, spans: choices([LogSpan.Min1, '1 min'], [LogSpan.Min5, '5 min'], [LogSpan.Min15, '15 min'], [LogSpan.Min30, '30 min'], [LogSpan.Hour1, '1 hour'], [LogSpan.Hours4, '4 hours'], [LogSpan.Day1, '1 day']) },
  outside: { type: 'outside', name: 'Outside', group: 'Activity', say: 'What CI, people and Jira did', min: [4, 5], def: [8, 11], max: [10, 30], option: { name: 'Show', choices: choices([OutsideShow.All, 'All'], [OutsideShow.Ci, 'CI'], [OutsideShow.Git, 'Git'], [OutsideShow.Jira, 'Jira'], [OutsideShow.Logs, 'Logs']) }, waitsFor: 'a kept list of outside changes' },
  diagrams: { type: 'diagrams', name: 'Diagrams', group: 'Activity', say: 'The newest drawing', min: [4, 6], def: [5, 9], max: [12, 24] },
  automations: { type: 'automations', name: 'Automations', group: 'Activity', say: 'What your rules did', min: [4, 4], def: [5, 7], max: [9, 20], waitsFor: 'a record of what rules did' },
} as const satisfies { readonly [K in WidgetType]: WidgetKind & { readonly type: K } } as Readonly<Record<WidgetType, WidgetKind>>

export const kindOf = (type: string): WidgetKind | undefined => (Object.hasOwn(WIDGETS, type) ? WIDGETS[type as WidgetType] : undefined)
export const defaultOption = (k: WidgetKind): string => k.option?.choices[0]?.id ?? ''
export const defaultSpan = (k: WidgetKind): string => k.spans?.[0]?.id ?? ''

export const Grid = { Wide: 'wide', Narrow: 'narrow' } as const
export type Grid = (typeof Grid)[keyof typeof Grid]
export const COLS: Readonly<Record<Grid, number>> = { wide: 18, narrow: 12 }
const WIDE_FROM_PX = 900
export const ROW_PX = 26
export const GAP_PX = 8
export const MAX_WIDGETS = 40
export const MAX_UNDO = 30
const LAYOUT_VERSION = 1

type Place = { x: number; y: number; w: number; h: number }
export type Widget = { id: string; type: string; option?: string; span?: string; wide: Place; narrow?: Place }
export type Layout = { version: typeof LAYOUT_VERSION; widgets: Widget[] }
export type Cell = Place & { id: string; type: WidgetType }
export const Drag = { Move: 'move', Size: 'size' } as const
export type Drag = (typeof Drag)[keyof typeof Drag]
export type Change = { x: number; y: number } | { w: number; h: number }
export type Problem = { field: string; message: string }

export const gridOf = (px: number): Grid => (px >= WIDE_FROM_PX ? Grid.Wide : Grid.Narrow)
export const pitchPx = (gridPx: number, cols: number): number => (gridPx - GAP_PX * (cols - 1)) / cols + GAP_PX
export const listRows = (rows: number): number => Math.max(0, rows - 2)

const clamp = (n: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, n))
const hits = (a: Place & { id: string }, b: Place & { id: string }): boolean => a.id !== b.id && a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h

function settle<T extends Place & { id: string }>(list: readonly T[], first?: string): T[] {
  const order = [...list].sort((a, b) => a.y - b.y || Number(b.id === first) - Number(a.id === first) || a.x - b.x)
  const put: T[] = []
  for (const it of order) {
    const bottom = Math.max(0, ...put.map(q => q.y + q.h))
    const p = { ...it, y: Math.min(it.y, bottom) }
    while (put.some(q => hits(p, q))) p.y++
    while (p.y > 0 && !put.some(q => hits({ ...p, y: p.y - 1 }, q))) p.y--
    put.push(p)
  }
  return put
}

export function sizeFor(k: WidgetKind, cols: number): { minW: number; maxW: number; minH: number; maxH: number } {
  const maxW = Math.min(k.max[0], cols)
  return { minW: Math.min(k.min[0], maxW), maxW, minH: k.min[1], maxH: k.max[1] }
}

function fit(cell: Cell, change: Change, cols: number): Cell {
  const s = sizeFor(WIDGETS[cell.type], cols)
  if ('w' in change) return { ...cell, w: clamp(change.w, s.minW, Math.min(s.maxW, cols - cell.x)), h: clamp(change.h, s.minH, s.maxH) }
  const w = clamp(cell.w, s.minW, s.maxW)
  return { ...cell, x: clamp(change.x, 0, cols - w), y: Math.max(0, change.y), w }
}

const changed = (cells: readonly Cell[], id: string, change: Change, cols: number): Cell[] => settle(cells.map(c => (c.id === id ? fit(c, change, cols) : c)), id)

function spotFor(cells: readonly Place[], w: number, h: number, cols: number): { x: number; y: number } {
  const bottom = Math.max(0, ...cells.map(c => c.y + c.h))
  for (let y = 0; y <= bottom; y++)
    for (let x = 0; x + w <= cols; x++) if (!cells.some(q => hits({ id: '\0', x, y, w, h }, { ...q, id: '' }))) return { x, y }
  return { x: 0, y: bottom }
}

const readingOrder = (a: Place, b: Place): number => a.y - b.y || a.x - b.x

export function cellsOf(layout: Layout, grid: Grid): Cell[] {
  const full = withNarrow(layout)
  return full.widgets.flatMap(w => {
    const k = kindOf(w.type)
    const p = grid === Grid.Wide ? w.wide : w.narrow
    return k && p ? [{ id: w.id, type: k.type, ...p }] : []
  })
}

function withCells(layout: Layout, grid: Grid, cells: readonly Cell[]): Layout {
  const by = new Map(cells.map(c => [c.id, { x: c.x, y: c.y, w: c.w, h: c.h }]))
  return { ...layout, widgets: layout.widgets.map(w => (by.has(w.id) ? { ...w, [grid]: by.get(w.id) } : w)) }
}

function withNarrow(layout: Layout): Layout {
  if (layout.widgets.every(w => w.narrow || !kindOf(w.type))) return layout
  const cols = COLS.narrow
  const placed: Cell[] = layout.widgets.flatMap(w => {
    const k = kindOf(w.type)
    return k && w.narrow ? [{ id: w.id, type: k.type, ...w.narrow }] : []
  })
  const missing = layout.widgets.flatMap(w => {
    const k = kindOf(w.type)
    return !w.narrow && k ? [{ w, k }] : []
  })
  missing.sort((a, b) => readingOrder(a.w.wide, b.w.wide))
  const made = new Map<string, Place>()
  for (const { w, k } of missing) {
    const s = sizeFor(k, cols)
    const size = { w: clamp(k.def[0], s.minW, s.maxW), h: k.def[1] }
    const at = spotFor(placed, size.w, size.h, cols)
    const p = { ...at, ...size }
    placed.push({ id: w.id, type: k.type, ...p })
    made.set(w.id, p)
  }
  return { ...layout, widgets: layout.widgets.map(w => (made.has(w.id) ? { ...w, narrow: made.get(w.id) } : w)) }
}

export function editLayout(layout: Layout, grid: Grid, id: string, change: Change): Layout {
  return withCells(layout, grid, changed(cellsOf(layout, grid), id, change, COLS[grid]))
}

export function placeAll(layout: Layout, grid: Grid, cells: readonly Cell[]): Layout {
  const limited = cells.map(c => {
    const s = sizeFor(WIDGETS[c.type], COLS[grid])
    return { ...c, w: clamp(c.w, s.minW, s.maxW), h: clamp(c.h, s.minH, s.maxH) }
  })
  return withCells(withNarrow(layout), grid, settle(limited))
}

export const Arrow = { Left: 'ArrowLeft', Right: 'ArrowRight', Up: 'ArrowUp', Down: 'ArrowDown' } as const
type Arrow = (typeof Arrow)[keyof typeof Arrow]
const STEP: Record<Arrow, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }
export const isArrow = (key: string): key is Arrow => Object.hasOwn(STEP, key)

export function nudge(layout: Layout, grid: Grid, id: string, arrow: Arrow, isResize: boolean): Layout {
  const cells = cellsOf(layout, grid)
  const cell = cells.find(c => c.id === id)
  if (!cell) return layout
  const [dx, dy] = STEP[arrow]
  if (isResize) return editLayout(layout, grid, id, { w: cell.w + dx, h: cell.h + dy })
  if (dx) return editLayout(layout, grid, id, { x: cell.x + dx, y: cell.y })
  const bottom = Math.max(0, ...cells.map(c => c.y + c.h))
  for (let step = 1; step <= bottom + 1; step++) {
    const next = editLayout(layout, grid, id, { x: cell.x, y: cell.y + dy * step })
    if (!sameLayout(next, layout)) return next
  }
  return layout
}

function newId(type: string, taken: ReadonlySet<string>, seed = Date.now()): string {
  for (let n = seed; ; n++) {
    const id = `${type}-${n.toString(36)}`.slice(0, 40)
    if (!taken.has(id)) return id
  }
}

export function addWidget(layout: Layout, type: WidgetType, id = newId(type, new Set(layout.widgets.map(w => w.id)))): Layout {
  const k = WIDGETS[type]
  const full = withNarrow(layout)
  const placeIn = (grid: Grid): Place => {
    const s = sizeFor(k, COLS[grid])
    const w = clamp(k.def[0], s.minW, s.maxW)
    return { ...spotFor(cellsOf(full, grid), w, k.def[1], COLS[grid]), w, h: k.def[1] }
  }
  const next: Layout = { ...full, widgets: [...full.widgets, { id, type, wide: placeIn(Grid.Wide), narrow: placeIn(Grid.Narrow) }] }
  return settleBoth(next)
}

export function removeWidget(layout: Layout, id: string): Layout {
  return settleBoth({ ...layout, widgets: layout.widgets.filter(w => w.id !== id) })
}

export function setOption(layout: Layout, id: string, option: string): Layout {
  return {
    ...layout,
    widgets: layout.widgets.map(w => {
      if (w.id !== id) return w
      const k = kindOf(w.type)
      const { option: _was, ...rest } = w
      return k && option !== defaultOption(k) && option ? { ...rest, option } : rest
    }),
  }
}

export function setSpan(layout: Layout, id: string, span: string): Layout {
  return {
    ...layout,
    widgets: layout.widgets.map(w => {
      if (w.id !== id) return w
      const k = kindOf(w.type)
      const { span: _was, ...rest } = w
      return k?.spans && span && span !== defaultSpan(k) ? { ...rest, span } : rest
    }),
  }
}

function settleBoth(layout: Layout): Layout {
  const full = withNarrow(layout)
  return withCells(withCells(full, Grid.Wide, settle(cellsOf(full, Grid.Wide))), Grid.Narrow, settle(cellsOf(full, Grid.Narrow)))
}

const ID = /^[A-Za-z0-9-]{1,40}$/
const TYPE = /^[a-z][a-z0-9-]{0,39}$/
const PLAIN_OPTION = /^[A-Za-z0-9._:@-]{1,200}$/
const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v)
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

export function isService(text: string): boolean {
  try {
    const place = parsePlace(text)
    return isReadable(place) && textOf(place) === text
  } catch (err) {
    if (err instanceof PlaceError) return false
    throw err
  }
}

const PICKED: Readonly<Record<Pick, (option: string) => boolean>> = { session: option => PLAIN_OPTION.test(option), service: isService }
const MOST_SPAN = 20

const spanIsValid = (k: WidgetKind | undefined, span: unknown): boolean => span === undefined || (typeof span === 'string' && (k ? (k.spans ?? []).some(c => c.id === span) : span.length <= MOST_SPAN))

function optionIsValid(k: WidgetKind, option: unknown): boolean {
  if (option === undefined) return true
  if (typeof option !== 'string' || !k.option) return false
  return k.option.choices.some(c => c.id === option) || (k.option.pick !== undefined && PICKED[k.option.pick](option))
}

function placeProblems(v: unknown, field: string, k: WidgetKind | undefined, cols: number): Problem[] {
  if (!isObj(v)) return [{ field, message: `${field} must be an object with x, y, w and h` }]
  const { x, y, w, h } = v
  if (![x, y, w, h].every(isInt)) return [{ field, message: `${field} needs whole numbers x, y, w and h` }]
  const p = { x, y, w, h } as Place
  const out: Problem[] = []
  if (p.x < 0 || p.y < 0) out.push({ field, message: `${field} can’t start below 0` })
  if (p.w < 1 || p.h < 1) out.push({ field, message: `${field} must be at least 1 × 1` })
  if (p.x + p.w > cols) out.push({ field, message: `${field} runs past column ${cols}` })
  if (k) {
    const s = sizeFor(k, cols)
    if (p.w < s.minW || p.w > s.maxW || p.h < s.minH || p.h > s.maxH) out.push({ field, message: `${field} must be from ${s.minW} × ${s.minH} to ${s.maxW} × ${s.maxH} for ${k.name}` })
  }
  return out
}

const placeOf = (v: unknown): Place => {
  const { x, y, w, h } = v as Place
  return { x, y, w, h }
}

export function check(raw: unknown): { layout: Layout; problems: [] } | { layout: null; problems: Problem[] } {
  const problems: Problem[] = []
  if (!isObj(raw)) return { layout: null, problems: [{ field: 'body', message: 'The layout must be an object' }] }
  if (raw.version !== LAYOUT_VERSION) problems.push({ field: 'version', message: `version must be ${LAYOUT_VERSION}` })
  if (!Array.isArray(raw.widgets)) return { layout: null, problems: [...problems, { field: 'widgets', message: 'widgets must be a list' }] }
  if (raw.widgets.length > MAX_WIDGETS) problems.push({ field: 'widgets', message: `At most ${MAX_WIDGETS} widgets` })
  const ids = new Set<string>()
  const widgets: Widget[] = []
  raw.widgets.forEach((v, i) => {
    const at = `widgets[${i}]`
    if (!isObj(v)) {
      problems.push({ field: at, message: `${at} must be an object` })
      return
    }
    const { id, type, option, wide, narrow } = v
    if (typeof id !== 'string' || !ID.test(id)) problems.push({ field: `${at}.id`, message: 'id must be 1 to 40 letters, digits and dashes' })
    else if (ids.has(id)) problems.push({ field: `${at}.id`, message: `id ${id} is used twice` })
    else ids.add(id)
    if (typeof type !== 'string' || !TYPE.test(type)) {
      problems.push({ field: `${at}.type`, message: 'type must name a widget' })
      return
    }
    const k = kindOf(type)
    const span = k && v.span === '' ? undefined : v.span
    if (k && !optionIsValid(k, option)) problems.push({ field: `${at}.option`, message: `${String(option)} isn’t an option of ${k.name}` })
    if (!k && option !== undefined && (typeof option !== 'string' || option.length > 200)) problems.push({ field: `${at}.option`, message: 'option must be text' })
    if (!spanIsValid(k, span)) problems.push({ field: `${at}.span`, message: k ? `${String(span)} isn’t a time span of ${k.name}` : 'span must be short text' })
    problems.push(...placeProblems(wide, `${at}.wide`, k, COLS.wide))
    if (narrow !== undefined) problems.push(...placeProblems(narrow, `${at}.narrow`, k, COLS.narrow))
    if (problems.length) return
    widgets.push({ id: String(id), type, ...(option !== undefined ? { option: String(option) } : {}), ...(span !== undefined ? { span: String(span) } : {}), wide: placeOf(wide), ...(narrow !== undefined ? { narrow: placeOf(narrow) } : {}) })
  })
  if (problems.length) return { layout: null, problems }
  const ones = Object.values(WIDGETS).filter(k => k.isOne && widgets.filter(w => w.type === k.type).length > 1)
  for (const k of ones) problems.push({ field: 'widgets', message: `The Hub holds one ${k.name}` })
  const layout: Layout = { version: LAYOUT_VERSION, widgets }
  for (const grid of [Grid.Wide, Grid.Narrow]) {
    const cells = layout.widgets.flatMap(w => {
      const p = grid === Grid.Wide ? w.wide : w.narrow
      return kindOf(w.type) && p ? [{ id: w.id, ...p }] : []
    })
    const clash = cells.find(a => cells.some(b => hits(a, b)))
    if (clash) problems.push({ field: 'widgets', message: `${clash.id} overlaps another widget on the ${grid} grid` })
  }
  return problems.length ? { layout: null, problems } : { layout, problems: [] }
}

function forgivingPlace(v: unknown, k: WidgetKind | undefined, cols: number): Place | undefined {
  if (!isObj(v) || ![v.x, v.y, v.w, v.h].every(isInt)) return undefined
  const s = k ? sizeFor(k, cols) : { minW: 1, maxW: cols, minH: 1, maxH: 1000 }
  const w = clamp(v.w as number, s.minW, s.maxW)
  return { x: clamp(v.x as number, 0, cols - w), y: Math.max(0, v.y as number), w, h: clamp(v.h as number, s.minH, s.maxH) }
}

export function normalize(raw: unknown): Layout | null {
  if (!isObj(raw) || raw.version !== LAYOUT_VERSION || !Array.isArray(raw.widgets)) return null
  const ids = new Set<string>()
  const ones = new Set<string>()
  const widgets: Widget[] = []
  for (const v of raw.widgets.slice(0, MAX_WIDGETS)) {
    if (!isObj(v) || typeof v.id !== 'string' || !ID.test(v.id) || ids.has(v.id) || typeof v.type !== 'string' || !TYPE.test(v.type)) continue
    const k = kindOf(v.type)
    if (k?.isOne && ones.has(k.type)) continue
    const wide = forgivingPlace(v.wide, k, COLS.wide)
    if (!wide) continue
    const narrow = forgivingPlace(v.narrow, k, COLS.narrow)
    const option = typeof v.option === 'string' && (k ? optionIsValid(k, v.option) && v.option !== defaultOption(k) : v.option.length <= 200) ? v.option : undefined
    const span = typeof v.span === 'string' && spanIsValid(k, v.span) && !(k && v.span === defaultSpan(k)) ? v.span : undefined
    ids.add(v.id)
    if (k?.isOne) ones.add(k.type)
    widgets.push({ id: v.id, type: v.type, ...(option ? { option } : {}), ...(span ? { span } : {}), wide, ...(narrow ? { narrow } : {}) })
  }
  return settleBoth({ version: LAYOUT_VERSION, widgets })
}

const START_WIDE: [WidgetType, number, number, number, number][] = [
  ['approvals', 0, 0, 5, 8],
  ['pipelines', 0, 8, 5, 7],
  ['prs', 0, 15, 5, 18],
  ['board', 5, 0, 8, 12],
  ['sessions', 5, 12, 8, 21],
  ['tickets', 13, 0, 5, 10],
  ['notes', 13, 10, 5, 6],
  ['monitors', 13, 16, 5, 17],
]

export const START: Layout = withNarrow({ version: LAYOUT_VERSION, widgets: START_WIDE.map(([type, x, y, w, h]) => ({ id: type, type, wide: { x, y, w, h } })) })

export const sameLayout = (a: Layout, b: Layout): boolean => JSON.stringify(a) === JSON.stringify(b)

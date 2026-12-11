import { atom, read, update } from 'claude-code'
import type { EngineInterface, RenderInput, UiScrollInput } from 'claude-code'

import type { Diagram, View } from '../types'
import { describe, log, logLines } from './log'
import { cacheDir, keep, SCALE, scratch } from './mermaid'
import { ensureRendered, removeRender } from './render'
import { type Cells, type Layout, clamp, fit, HOME, layout, pan, zoomAt } from './viewport'

const VIEWPORT_LEFT = 1
const VIEWPORT_TOP = 2
const CHROME_ROWS = 5
const TAB_MAX = 18
const MAX_DIAGRAMS = 50
const MAX_SESSIONS = 20
const PAN_KEYS = [
  ['h', '←', -1, 0],
  ['j', '↓', 0, 1],
  ['k', '↑', 0, -1],
  ['l', '→', 1, 0],
] as const

const diagrams = atom({ plugin: 'diagram-pane', key: 'diagrams' } as const, [], {
  shape: 'diagrams-2',
})
const current = atom({ plugin: 'diagram-pane', key: 'current' } as const, 0)
const view = atom({ plugin: 'diagram-pane', key: 'view' } as const, HOME)
const logOpen = atom({ plugin: 'diagram-pane', key: 'logOpen' } as const, false)
const redraws = atom({ plugin: 'diagram-pane', key: 'redraws' } as const, 0)

let shown: { file: string; base: Cells; room: Cells; at: Layout } | undefined
let source = { file: '', base64: '' }
let lastView: string | undefined
let viewSwitches = 0
let lastFrame = ''

const tabLabel = (title: string) =>
  title.length > TAB_MAX ? `${title.slice(0, TAB_MAX - 1)}…` : title

const tabWindow = (titles: string[], index: number, columns: number) => {
  const width = (i: number) => tabLabel(titles[i] ?? '').length + 3
  const room = columns - 8
  let start = index
  let end = index + 1
  let used = width(index)
  for (let grew = true; grew; ) {
    grew = false
    if (end < titles.length && used + width(end) <= room) {
      used += width(end++)
      grew = true
    }
    if (start > 0 && used + width(start - 1) <= room) {
      used += width(--start)
      grew = true
    }
  }
  return { start, end }
}

type Saved = { diagrams: Diagram[]; current: number; used: number }

let loadedSession: string | undefined

const SESSION = 'session:'

async function savedSession($: EngineInterface, id: string) {
  const saved = await $.store.get(`${SESSION}${id}`)
  return saved && typeof saved === 'object' ? (saved as Saved) : undefined
}

async function migrateSessions($: EngineInterface) {
  const all = await $.store.get('sessions')
  if (!all || typeof all !== 'object') return
  for (const [id, saved] of Object.entries(all as Record<string, Saved>))
    if (!(await savedSession($, id))) await $.store.set(`${SESSION}${id}`, saved)
  await $.store.delete('sessions')
}

async function listedNow($: EngineInterface): Promise<Set<string>> {
  const panes = `${await cacheDir($)}/panes`
  const out = new Set<string>()
  let entries: { name: string; isLink?: boolean; kind?: string }[] = []
  try {
    entries = await $.fs.list(panes)
  } catch {
    return out
  }
  for (const { name, isLink, kind } of entries) {
    if (isLink || (kind && kind !== 'file') || !name.endsWith('.json')) continue
    try {
      const shown = JSON.parse(await $.fs.read(`${panes}/${name}`)) as { diagrams?: { file?: unknown }[] }
      for (const d of Array.isArray(shown.diagrams) ? shown.diagrams : []) if (typeof d?.file === 'string') out.add(d.file)
    } catch {
    }
  }
  return out
}

async function pruneSessions($: EngineInterface) {
  const keys = (await $.store.keys()).filter(k => k.startsWith(SESSION))
  if (keys.length <= MAX_SESSIONS) return
  const saved = await Promise.all(keys.map(async key => ({ key, saved: await savedSession($, key.slice(SESSION.length)) })))
  saved.sort((a, b) => (b.saved?.used ?? 0) - (a.saved?.used ?? 0))
  const listed = await listedNow($)
  for (const { key, saved: old } of saved.slice(MAX_SESSIONS)) {
    if ((old?.diagrams ?? []).some(d => listed.has(d.file))) continue
    for (const diagram of old?.diagrams ?? []) await removeRender($, diagram)
    await $.store.delete(key)
  }
}

let saving: Promise<void> = Promise.resolve()

function persist($: EngineInterface) {
  saving = saving.catch(() => undefined).then(() => save($))
  return saving
}

async function save($: EngineInterface) {
  const entry: Saved = { diagrams: await read($, diagrams), current: await read($, current), used: Date.now() }
  const key = `${SESSION}${await $.session.id()}`
  if (entry.diagrams.length) {
    await $.store.set(key, entry)
    await pruneSessions($)
  } else await $.store.delete(key)
  await publish($)
}

async function jobId($: EngineInterface) {
  const dir = await $.env.get('CLAUDE_JOB_DIR')
  return dir ? dir.replace(/\/+$/, '').split('/').pop() || undefined : undefined
}

async function paneFile($: EngineInterface) {
  const job = await jobId($)
  if (job) return `${await cacheDir($)}/panes/job-${job}.json`
  const tmux = await $.env.get('TMUX')
  const pane = await $.env.get('TMUX_PANE')
  if (!tmux || !pane) return undefined
  const socket = tmux.split(',')[0]!.split('/').pop()
  return `${await cacheDir($)}/panes/${socket}-${pane.replace('%', '')}.json`
}

async function fileOwner($: EngineInterface, file: string): Promise<{ session: string; tabs: boolean }> {
  try {
    const shown = JSON.parse(await $.fs.read(file)) as { session?: unknown; diagrams?: unknown }
    return { session: typeof shown.session === 'string' ? shown.session : '', tabs: Array.isArray(shown.diagrams) && shown.diagrams.length > 0 }
  } catch {
    return { session: '', tabs: false }
  }
}

async function publish($: EngineInterface, cleared = false): Promise<boolean> {
  const file = await paneFile($)
  if (!file) return false
  const list = (await read($, diagrams)).map(({ id, title, file, width, height, mermaid, svg }) => ({ id, title, file, width, height, kind: svg ? 'svg' : 'mermaid', source: svg || mermaid }))
  const session = cleared ? '' : await $.session.id()
  if (!cleared && !list.length) {
    const owner = await fileOwner($, file)
    if (owner.session && owner.session !== session && owner.tabs) return false
  }
  const state = { session, diagrams: list, current: await read($, current), closes: 1 }
  const tmp = await scratch($)
  if (!tmp) {
    log($, 'warn', 'pane file not written', { path: file, err: "couldn't make a folder to write in" })
    return false
  }
  try {
    await $.fs.write(`${tmp}/pane.json`, JSON.stringify(state))
    await $.process.run(['mkdir', '-p', file.slice(0, file.lastIndexOf('/'))])
    const why = await keep($, `${tmp}/pane.json`, file)
    if (why) log($, 'warn', 'pane file not written', { path: file, err: why })
    return !why
  } catch (error) {
    log($, 'warn', 'pane file not written', { path: file, err: describe(error) })
    return false
  } finally {
    await $.process.run(['rm', '-rf', tmp])
  }
}

const closesDir = (file: string) => `${file.replace(/\.json$/, '')}.closed`

const CLOSE_NAME = /^\d+-[a-z0-9]+$/

const REMOVE_IN = 'cd -P -- "$1" && [ "$(stat -c %d:%i .)" = "$2" ] && shift 2 && rm -f -- "$@"'

async function takeCloses($: EngineInterface, file: string) {
  const dir = closesDir(file)
  const here = await $.fs.stat(dir).catch(() => null)
  if (here?.isLink) {
    log($, 'warn', 'viewer closes refused', { path: dir, err: 'a link' })
    return
  }
  const id = (await $.process.run(['stat', '-c', '%d:%i', '--', dir])).stdout.trim()
  let names: string[]
  try {
    names = (await $.fs.list(dir)).filter(e => !e.isLink).map(e => e.name).filter(n => CLOSE_NAME.test(n))
  } catch {
    return
  }
  if (!names.length) return
  const gone = new Set(
    names.flatMap(n => {
      try {
        return [decodeURIComponent(n)]
      } catch {
        return []
      }
    }),
  )
  const before = await read($, diagrams)
  const showing = before[Math.min(await read($, current), before.length - 1)]
  const list = await update($, diagrams, all => all.filter(d => !gone.has(d.id)))
  const kept = showing ? list.indexOf(showing) : -1
  await update($, current, i => clamp(kept >= 0 ? kept : i, 0, Math.max(0, list.length - 1)))
  if (!(await publish($))) return
  if (id) await $.process.run(['sh', '-c', REMOVE_IN, 'sh', dir, id, ...names])
  log($, 'info', 'viewer closes taken', { count: names.length, closed: before.length - list.length })
}

async function syncFromViewer($: EngineInterface) {
  const file = await paneFile($)
  if (!file) return
  await takeCloses($, file)
  let shown: { session?: unknown; diagrams?: unknown; current?: unknown }
  try {
    shown = JSON.parse(await $.fs.read(file))
  } catch {
    return
  }
  if (shown.session !== (await $.session.id()) || !Array.isArray(shown.diagrams)) return
  const kept = new Set((shown.diagrams as { id?: unknown }[]).map(d => d.id))
  const list = await update($, diagrams, all => all.filter(d => kept.has(d.id)))
  await update($, current, () => clamp(Number(shown.current) || 0, 0, Math.max(0, list.length - 1)))
}

export async function restore($: EngineInterface) {
  await $.store.delete('diagrams')
  await $.store.delete('current')
  await migrateSessions($)
  loadedSession = await $.session.id()
  const saved = await savedSession($, loadedSession)
  const list = await update($, diagrams, () => saved?.diagrams ?? [])
  await update($, current, () => clamp(saved?.current ?? 0, 0, Math.max(0, list.length - 1)))
  await update($, view, () => HOME)
  await publish($)
  try {
    await pruneJobFiles($)
  } catch (error) {
    log($, 'warn', 'job files not pruned', { err: describe(error) })
  }
  return list.length
}

async function prepare($: EngineInterface) {
  if (loadedSession !== (await $.session.id())) await restore($)
  await syncFromViewer($)
}

export async function endSession($: EngineInterface, reason: string) {
  await syncFromViewer($)
  await persist($)
  loadedSession = undefined
  const file = await paneFile($)
  if (!file) return
  if (reason === 'clear' || reason === 'resume') {
    await update($, diagrams, () => [])
    await update($, current, () => 0)
    await publish($, true)
  } else if (!(await jobId($)) && [await $.session.id(), ''].includes((await fileOwner($, file)).session)) {
    await $.process.run(['rm', '-rf', file, closesDir(file)])
  }
}

async function pruneJobFiles($: EngineInterface) {
  const dir = await $.env.get('CLAUDE_JOB_DIR')
  if (!dir) return
  const jobs = dir.replace(/\/+$/, '').split('/').slice(0, -1).join('/')
  const panes = `${await cacheDir($)}/panes`
  for (const { name } of await $.fs.list(panes)) {
    const job = name.match(/^job-(.+)\.json$/)?.[1]
    if (job && !(await $.fs.exists(`${jobs}/${job}`))) await $.process.run(['rm', '-rf', `${panes}/${name}`, closesDir(`${panes}/${name}`)])
  }
}

export async function addDiagram($: EngineInterface, diagram: Diagram) {
  await prepare($)
  let list = [...(await read($, diagrams)), diagram]
  while (list.length > MAX_DIAGRAMS) {
    const oldest = list.reduce((a, b) => (b.opened < a.opened ? b : a))
    await removeRender($, oldest)
    list = list.filter(d => d !== oldest)
  }
  await update($, diagrams, () => list)
  await update($, current, () => list.length - 1)
  await update($, view, () => HOME)
  await persist($)
  return list.length
}

async function open($: EngineInterface, id: string | undefined) {
  await prepare($)
  const now = Date.now()
  const at = (await read($, diagrams)).findIndex(d => d.id === id)
  if (at < 0) return
  const list = await update($, diagrams, all => all.map((d, i) => (i === at ? { ...d, opened: now } : d)))
  await update($, current, () => clamp(at, 0, list.length - 1))
  await update($, view, () => HOME)
  await persist($)
}

function frame($: EngineInterface, facts: Record<string, unknown>) {
  const text = JSON.stringify(facts)
  if (text === lastFrame) return
  lastFrame = text
  log($, 'debug', 'pane drawn', facts)
}

async function redraw($: EngineInterface) {
  log($, 'info', 'redraw pressed')
  await update($, redraws, n => n + 1)
}

async function showing($: EngineInterface) {
  const list = await read($, diagrams)
  return list[Math.min(await read($, current), list.length - 1)]
}

async function zoomBy($: EngineInterface, diagram: Diagram, steps: number, column: number, row: number) {
  if (shown?.file !== diagram.file) return
  const { base, room, at } = shown
  await update($, view, v => zoomAt(v, base, at, room, steps, column, row))
}

async function panBy($: EngineInterface, diagram: Diagram, dx: number, dy: number) {
  if (shown?.file !== diagram.file) return
  const { room, at } = shown
  await update($, view, v => pan(v, at, room, dx, dy))
}

export async function scrollPane($: EngineInterface, e: UiScrollInput) {
  const diagram = await showing($)
  if (!diagram || !shown) return {}
  if (!e.pointer) {
    await panBy($, diagram, 0, Math.sign(e.by))
    return {}
  }
  const { room } = shown
  const column = e.pointer.column - VIEWPORT_LEFT
  const row = e.pointer.row - VIEWPORT_TOP
  const inside = column >= 0 && column < room.columns && row >= 0 && row < room.rows
  await zoomBy(
    $,
    diagram,
    -e.by,
    inside ? column : Math.floor(room.columns / 2),
    inside ? row : Math.floor(room.rows / 2),
  )
  return {}
}

function drawLog($: EngineInterface, e: RenderInput<'Pane', 'terminal'>) {
  const { Box, Text, Button } = $.ui.resolve(e)
  const all = logLines()
  const tail = all.slice(-Math.max(1, e.props.scroll.bodyRows - 3))
  return (
    <Box flexDirection="column" paddingX={1}>
      <Box gap={1}>
        <Text bold>Log</Text>
        <Text dimColor>
          {all.length} lines · also in the hub's logs, diagram-pane.log
        </Text>
      </Box>
      <Box flexDirection="column" marginTop={1}>
        {tail.length === 0 ? <Text dimColor>Nothing logged yet.</Text> : null}
        {tail.map((line, i) => (
          <Text key={`line-${i}`} wrap="truncate-end" color={/ (ERROR|WARN) /.test(line) ? 'error' : undefined}>
            {line}
          </Text>
        ))}
      </Box>
      <Box gap={1} marginTop={1}>
        <Button key="log" hotkey="d" plain label="back to diagrams" onPress={() => update($, logOpen, () => false)} />
      </Box>
    </Box>
  )
}

type Shown =
  | { kind: 'log' }
  | { kind: 'empty'; inView: string }
  | { kind: 'redrawing'; diagram: Diagram; error?: string }
  | { kind: 'diagram'; inView: string; list: Diagram[]; index: number; diagram: Diagram; view: View; png: string; imageKey: string }

const repairing = new Set<string>()
const repairFailed = new Map<string, string>()

async function repair($: EngineInterface, saved: Diagram) {
  if (repairing.has(saved.id)) return
  repairing.add(saved.id)
  try {
    const drawn = await ensureRendered($, saved)
    source = { file: drawn.file, base64: (await $.fs.read(drawn.file, { as: 'bytes' })).base64 }
    await update($, diagrams, all => all.map(d => (d.id === saved.id ? drawn : d)))
    log($, 'info', 'diagram redrawn', { id: saved.id, title: saved.title })
    await persist($)
  } catch (error) {
    repairFailed.set(saved.id, describe(error))
    log($, 'error', 'diagram redraw failed', { id: saved.id, err: describe(error) })
    await update($, redraws, n => n + 1)
  } finally {
    repairing.delete(saved.id)
  }
}

async function paneData($: EngineInterface, e: RenderInput<'Pane', 'terminal'>): Promise<Shown> {
  const inView = e.props.view.agentId ?? 'main'
  if (lastView !== undefined && inView !== lastView) {
    viewSwitches++
    log($, 'debug', 'view switched', { from: lastView, to: inView })
  }
  lastView = inView
  if (await read($, logOpen)) return { kind: 'log' }

  const list = await read($, diagrams)
  const index = Math.min(await read($, current), list.length - 1)
  const diagram = list[index]
  if (!diagram) return { kind: 'empty', inView }
  const imageKey = `diagram-${await read($, redraws)}-${viewSwitches}`
  if (source.file !== diagram.file) {
    const found = await $.fs.stat(diagram.file).catch(() => undefined)
    if (found?.kind !== 'file') {
      const error = repairFailed.get(diagram.id)
      if (!error && !repairing.has(diagram.id)) $.clock.after(0, () => void repair($, diagram))
      return { kind: 'redrawing', diagram, error }
    }
    const { base64 } = await $.fs.read(diagram.file, { as: 'bytes' })
    source = { file: diagram.file, base64 }
    log($, 'debug', 'image read', { path: diagram.file, kib: Math.round((base64.length * 3) / 4 / 1024) })
  }
  return { kind: 'diagram', inView, list, index, diagram, view: await read($, view), png: source.base64, imageKey }
}

type Placed = { space: Cells; base: Cells; at: Layout; room: Cells }

function paneLayout(e: RenderInput<'Pane', 'terminal'>, diagram: Diagram, v: View): Placed {
  const space = { columns: e.props.bodyColumns - 2, rows: e.props.scroll.bodyRows - CHROME_ROWS }
  const base = fit(diagram, space, Math.round(diagram.width / (SCALE * 4)))
  const at = layout(base, space, v)
  const room = { columns: Math.min(space.columns, at.columns), rows: Math.min(space.rows, at.rows) }
  return { space, base, at, room }
}

export async function drawPane($: EngineInterface, e: RenderInput<'Pane', 'terminal'>) {
  const data = await paneData($, e)
  if (data.kind === 'log') return drawLog($, e)
  if (data.kind !== 'diagram') {
    shown = undefined
    if (data.kind === 'empty') frame($, { view: data.inView, placement: e.props.placement, empty: true })
    return data.kind === 'empty' ? emptyView($, e) : redrawingView($, e, data.diagram, data.error)
  }
  const placed = paneLayout(e, data.diagram, data.view)
  shown = { file: data.diagram.file, base: placed.base, room: placed.room, at: placed.at }
  frame($, {
    view: data.inView,
    placement: e.props.placement,
    body: placed.space,
    fit: placed.base,
    title: data.diagram.title,
    key: data.imageKey,
  })
  return diagramView($, e, data, placed)
}

function emptyView($: EngineInterface, e: RenderInput<'Pane', 'terminal'>) {
  const { Box, Text, Button } = $.ui.resolve(e)
  return (
    <Box flexDirection="column" paddingX={1}>
      <Box gap={1}>
        <Text color="claude">◆</Text>
        <Text bold>Diagrams</Text>
      </Box>
      <Box marginTop={1}>
        <Text dimColor>Ask for a diagram and it draws here.</Text>
      </Box>
      <Box marginTop={1}>
        <Button key="log" hotkey="d" plain label="log" onPress={() => update($, logOpen, () => true)} />
      </Box>
    </Box>
  )
}

function redrawingView($: EngineInterface, e: RenderInput<'Pane', 'terminal'>, diagram: Diagram, error?: string) {
  const { Box, Text, Button } = $.ui.resolve(e)
  const again = () => {
    repairFailed.delete(diagram.id)
    return redraw($)
  }
  return (
    <Box flexDirection="column" paddingX={1}>
      <Box gap={1}>
        <Text color="claude">◆</Text>
        <Text bold>{diagram.title}</Text>
      </Box>
      <Box marginTop={1}>
        {error ? (
          <Text color="error">Couldn't draw it again: {error}</Text>
        ) : (
          <Text dimColor>Its picture left the cache; drawing it again…</Text>
        )}
      </Box>
      <Box gap={1} marginTop={1}>
        {error ? <Button key="redraw" hotkey="r" plain label="try again" onPress={again} /> : null}
        <Button key="log" hotkey="d" plain label="log" onPress={() => update($, logOpen, () => true)} />
      </Box>
    </Box>
  )
}

function diagramView(
  $: EngineInterface,
  e: RenderInput<'Pane', 'terminal'>,
  data: Extract<Shown, { kind: 'diagram' }>,
  { space, at, room }: Placed,
) {
  const { Box, Text, Button, Image, Link } = $.ui.resolve(e)
  const { list, index, diagram, view: v } = data
  const select = (to: (n: number) => number) => () => open($, list[clamp(to(index), 0, list.length - 1)]?.id)
  const image = <Image key={data.imageKey} source={{ png: data.png }} columns={at.columns} rows={at.rows} alt={diagram.title} />
  const tabs = tabWindow(
    list.map(d => d.title),
    index,
    space.columns,
  )

  return (
    <Box flexDirection="column" paddingX={1}>
      <Box gap={1}>
        {tabs.start > 0 && <Text dimColor>‹ {tabs.start}</Text>}
        {list.slice(tabs.start, tabs.end).map((d, i) => {
          const at = tabs.start + i
          return (
            <Button key={`tab-${at}`} plain onPress={select(() => at)}>
              <Text inverse={at === index} bold={at === index} dimColor={at !== index}>
                {` ${tabLabel(d.title)} `}
              </Text>
            </Button>
          )
        })}
        {tabs.end < list.length && <Text dimColor>{list.length - tabs.end} ›</Text>}
      </Box>
      {v.zoom > 1 ? (
        <Box marginTop={1} width={room.columns} height={room.rows} overflow="hidden">
          <Box position="absolute" top={-at.top} left={-at.left}>
            {image}
          </Box>
        </Box>
      ) : (
        <Box marginTop={1}>{image}</Box>
      )}
      <Box gap={1} marginTop={1}>
        <Button key="prev" hotkey="p" plain label="prev" onPress={select(n => n - 1)} />
        <Button key="next" hotkey="n" plain label="next" onPress={select(n => n + 1)} />
        <Button key="in" hotkey="i" plain label="in" onPress={() => zoomBy($, diagram, 1, room.columns / 2, room.rows / 2)} />
        <Button key="out" hotkey="o" plain label="out" onPress={() => zoomBy($, diagram, -1, room.columns / 2, room.rows / 2)} />
        <Button key="reset" hotkey="0" plain label="reset" onPress={() => update($, view, () => HOME)} />
        <Button key="redraw" hotkey="r" plain label="redraw" onPress={() => redraw($)} />
        <Button key="log" hotkey="d" plain label="log" onPress={() => update($, logOpen, () => true)} />
        <Link href={`file://${diagram.file}`} label="open full size" />
      </Box>
      <Box gap={1}>
        {PAN_KEYS.map(([key, label, dx, dy]) => (
          <Button key={`pan-${key}`} hotkey={key} plain label={label} onPress={() => panBy($, diagram, dx, dy)} />
        ))}
        <Text dimColor>
          scroll to zoom{v.zoom > 1 ? ` · ${v.zoom.toFixed(1)}x` : ''}
        </Text>
      </Box>
    </Box>
  )
}

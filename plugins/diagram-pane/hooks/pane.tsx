import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { Diagram } from '../types'
import { describe, log, unread } from './log'
import { cacheDir, keep, scratch } from './mermaid'

const MAX_DIAGRAMS = 50
const MAX_SESSIONS = 20

const diagrams = atom({ plugin: 'diagram-pane', key: 'diagrams' } as const, [], {
  shape: 'diagrams-2',
})
const current = atom({ plugin: 'diagram-pane', key: 'current' } as const, 0)

const clamp = (n: number, low: number, high: number) => Math.max(low, Math.min(high, n))

async function removeRender($: EngineInterface, diagram: Diagram) {
  await $.process.run(['rm', '-f', diagram.file, ...(diagram.svg ? [diagram.file.replace(/\.png$/, '.svg')] : [])])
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
  } catch (error) {
    await unread($, 'pane files unlisted', panes, error)
    return out
  }
  for (const { name, isLink, kind } of entries) {
    if (isLink || (kind && kind !== 'file') || !name.endsWith('.json')) continue
    const path = `${panes}/${name}`
    try {
      const shown = JSON.parse(await $.fs.read(path)) as { diagrams?: { file?: unknown }[] }
      for (const d of Array.isArray(shown.diagrams) ? shown.diagrams : []) if (typeof d?.file === 'string') out.add(d.file)
    } catch (error) {
      await unread($, 'pane file unreadable', path, error)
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

let working: Promise<unknown> = Promise.resolve()

function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const turn = working.then(work, work)
  working = turn
  return turn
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

async function jobDir($: EngineInterface) {
  const dir = (await $.env.get('CLAUDE_JOB_DIR')) || (await $.env.get('DOMINUS_JOB_DIR'))
  return dir ? dir.replace(/\/+$/, '') : undefined
}

async function jobId($: EngineInterface) {
  return (await jobDir($))?.split('/').pop() || undefined
}

async function jobFolders($: EngineInterface, own: string) {
  const home = await $.env.get('HOME')
  const claude = (await $.env.get('CLAUDE_CONFIG_DIR')) || `${home}/.claude`
  const state = (await $.env.get('XDG_STATE_HOME')) || `${home}/.local/state`
  return [own.split('/').slice(0, -1).join('/'), `${claude}/jobs`, `${state}/agent-hub/jobs`]
}

async function hasJob($: EngineInterface, folders: string[], job: string) {
  for (const folder of folders) if (await $.fs.exists(`${folder}/${job}`)) return true
  return false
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

async function readPane($: EngineInterface, file: string): Promise<string> {
  const st = await $.fs.stat(file)
  if (st.isLink || st.kind !== 'file') throw new Error(`${file} is not a plain file`)
  return $.fs.read(file)
}

async function fileOwner($: EngineInterface, file: string): Promise<{ session: string; tabs: boolean }> {
  try {
    const shown = JSON.parse(await readPane($, file)) as { session?: unknown; diagrams?: unknown }
    return { session: typeof shown.session === 'string' ? shown.session : '', tabs: Array.isArray(shown.diagrams) && shown.diagrams.length > 0 }
  } catch (error) {
    await unread($, 'pane file unreadable', file, error)
    return { session: '', tabs: false }
  }
}

async function publish($: EngineInterface, cleared = false): Promise<boolean> {
  const file = await paneFile($)
  if (!file) return false
  const list = await listed($)
  const session = cleared ? '' : await $.session.id()
  if (!cleared && !list.length) {
    const owner = await fileOwner($, file)
    if (owner.session && owner.session !== session && owner.tabs) return false
  }
  return writePane($, file, { session, diagrams: list, current: await read($, current), closes: 1 })
}

async function listed($: EngineInterface) {
  return (await read($, diagrams)).map(({ id, title, file, width, height, mermaid, svg }) => ({ id, title, file, width, height, kind: svg ? 'svg' : 'mermaid', source: svg || mermaid }))
}

const endedFile = (panes: string, name: string) => `${panes}/ended-${name}.json`

async function handOver($: EngineInterface): Promise<boolean> {
  const list = await listed($)
  if (!list.length) return true
  const session = await $.session.id()
  return writePane($, endedFile(`${await cacheDir($)}/panes`, session), { session, diagrams: list, current: await read($, current), closes: 1 })
}

type PaneState = { session: string; diagrams: Awaited<ReturnType<typeof listed>>; current: number; closes: 1 }

async function writePane($: EngineInterface, file: string, state: PaneState): Promise<boolean> {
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
  const here = await $.fs.stat(dir).catch(error => unread($, 'viewer closes unreadable', dir, error))
  if (here?.isLink) {
    log($, 'warn', 'viewer closes refused', { path: dir, err: 'a link' })
    return
  }
  const id = (await $.process.run(['stat', '-c', '%d:%i', '--', dir])).stdout.trim()
  let names: string[]
  try {
    names = (await $.fs.list(dir)).filter(e => !e.isLink).map(e => e.name).filter(n => CLOSE_NAME.test(n))
  } catch (error) {
    await unread($, 'viewer closes unreadable', dir, error)
    return
  }
  if (!names.length) return
  const gone = new Set(
    names.flatMap(n => {
      try {
        return [decodeURIComponent(n)]
      } catch (error) {
        log($, 'warn', 'viewer close unreadable', { path: `${dir}/${n}`, err: describe(error) })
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
    shown = JSON.parse(await readPane($, file))
  } catch (error) {
    await unread($, 'pane file unreadable', file, error)
    return
  }
  if (shown.session !== (await $.session.id()) || !Array.isArray(shown.diagrams)) return
  const kept = new Set((shown.diagrams as { id?: unknown }[]).map(d => d.id))
  const list = await update($, diagrams, all => all.filter(d => kept.has(d.id)))
  await update($, current, () => clamp(Number(shown.current) || 0, 0, Math.max(0, list.length - 1)))
}

export function restore($: EngineInterface) {
  return inTurn(() => restoreNow($))
}

async function restoreNow($: EngineInterface) {
  await $.store.delete('diagrams')
  await $.store.delete('current')
  await migrateSessions($)
  loadedSession = await $.session.id()
  const saved = await savedSession($, loadedSession)
  const list = await update($, diagrams, () => saved?.diagrams ?? [])
  await update($, current, () => clamp(saved?.current ?? 0, 0, Math.max(0, list.length - 1)))
  await publish($)
  try {
    await pruneJobFiles($)
  } catch (error) {
    log($, 'warn', 'job files not pruned', { err: describe(error) })
  }
  return list.length
}

async function prepare($: EngineInterface) {
  if (loadedSession !== (await $.session.id())) await restoreNow($)
  await syncFromViewer($)
}

export function endSession($: EngineInterface, reason: string) {
  return inTurn(() => endNow($, reason))
}

async function endNow($: EngineInterface, reason: string) {
  await syncFromViewer($)
  await save($)
  loadedSession = undefined
  const file = await paneFile($)
  if (!file) return
  if (reason === 'clear' || reason === 'resume') {
    await handOver($)
    await update($, diagrams, () => [])
    await update($, current, () => 0)
    await publish($, true)
  } else if (!(await jobId($)) && [await $.session.id(), ''].includes((await fileOwner($, file)).session)) {
    if (await handOver($)) await $.process.run(['rm', '-rf', file, closesDir(file)])
  }
}

async function pruneJobFiles($: EngineInterface) {
  const dir = await jobDir($)
  if (!dir) return
  const folders = await jobFolders($, dir)
  const panes = `${await cacheDir($)}/panes`
  for (const { name } of await $.fs.list(panes)) {
    const job = name.match(/^job-(.+)\.json$/)?.[1]
    if (!job || (await hasJob($, folders, job))) continue
    const why = await keep($, `${panes}/${name}`, endedFile(panes, `job-${job}`))
    if (why) log($, 'warn', 'job file not handed over', { path: `${panes}/${name}`, err: why })
    else await $.process.run(['rm', '-rf', closesDir(`${panes}/${name}`)])
  }
}

export function addDiagram($: EngineInterface, diagram: Diagram) {
  return inTurn(() => addNow($, diagram))
}

async function addNow($: EngineInterface, diagram: Diagram) {
  await prepare($)
  let list = [...(await read($, diagrams)), diagram]
  while (list.length > MAX_DIAGRAMS) {
    const oldest = list.reduce((a, b) => (b.opened < a.opened ? b : a))
    await removeRender($, oldest)
    list = list.filter(d => d !== oldest)
  }
  await update($, diagrams, () => list)
  await update($, current, () => list.length - 1)
  await save($)
  return list.length
}

import { createHash } from 'node:crypto'
import { readdirSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'

import { type StripMonitor, lanes, monitorsOf } from '../../agents/board.ts'
import { brokeTags } from '../../agents/classify.ts'
import type { Agent, Monitor } from '../../agents/classify.ts'
import { logger, onceLogger, warnOnce } from '../../core/log.ts'
import { withLockSync } from '../../core/lock.ts'
import { file } from '../../core/contract.ts'
import { TRAY_LISTS } from '../../core/paths.ts'
import { t } from '../../core/text.ts'
import { load as settings } from '../../settings/settings.ts'
import { ago } from '../../core/plain.ts'
import { type Proposal, onApprovals, waitsOnYou } from '../../agents/proposals.ts'
import { approvalRow, handedRow } from './approvals.ts'
import { monitorLink } from './links.ts'
import { type ApprovalRow, type MonitorRow, type Row, type Section, agentOf, asker, place, row, where } from './rows.ts'
import { type JsonRecord, isRecord, readJsonFile, str, writeAtomic } from '../../core/json.ts'

export const TRAY = TRAY_LISTS
export type TrayList = 'seen' | 'dismissed' | 'notified'
const NOTES = file('notes')

const log = logger('tray')

export type Note = { file: string; title: string; message: string; session: string; pane: string; tmux?: string; at: number }

export type TrayItem = Row & Partial<Omit<ApprovalRow, keyof Row>> & { new: boolean; age: string; notified?: boolean }
export type TrayItems = {
  counts: Record<Section, number>
  unseen: boolean
  alert: boolean
  items: TrayItem[]
}

const monitorRow = (section: Section, glyph: string, m: Monitor, a: Agent, title: string, meta: string, since: number): MonitorRow => ({
  ...row(section, glyph, `${m.state === 'action' ? 'm' : 'mw'}:${m.key}:${m.event?.at ?? 0}`, a, title, meta, since, ['go']),
  link: monitorLink(m),
})

const promptKey = (a: Pick<Agent, 'via' | 'cmd'>): string => createHash('sha1').update(`${a.via}\n${a.cmd}`).digest('hex').slice(0, 8)

function needsRows(a: Agent): Row[] {
  if (a.need === 'permission') return [row('you', '▲', `p:${a.id}:${promptKey(a)}:${a.since}`, a, a.cmd, asker(a), a.since, ['allow', 'deny', 'go'])]
  if (a.need === 'question') return [row('you', '?', `q:${a.id}:${a.since}`, a, a.cmd, asker(a), a.since, ['go'])]
  return [row('you', '▲', `i:${a.id}:${a.since}`, a, a.cmd, `${place(a)} · ${where(a)}`, a.since, ['go'])]
}

function raisedRow(m: StripMonitor<Agent>, brokeSet: ReadonlySet<string>): MonitorRow {
  const broke = brokeSet.has(m.event?.tag ?? '')
  return monitorRow(broke ? 'broke' : 'watch', broke ? '✗' : '▲', m, m.agent, m.event?.line ?? m.description, `${place(m.agent)} · ${m.description}`, m.event?.at ?? m.agent.since)
}

const wasSeen = (seen: ReadonlySet<string>, id: string): boolean => seen.has(id) || (id.startsWith('mw:') && seen.has(`m:${id.slice(3)}`))

export const seenIds = (listed: readonly string[], was: ReadonlySet<string>, shown?: ReadonlySet<string>): string[] => {
  const ids = shown ? listed.filter(id => shown.has(id) || wasSeen(was, id)) : listed
  return [...ids, ...ids.filter(id => id.startsWith('mw:') && was.has(`m:${id.slice(3)}`)).map(id => `m:${id.slice(3)}`)]
}

function noteRow(n: Note, agents: readonly Agent[]): Row {
  const a = agentOf(agents, n.session, n.pane, n.tmux)
  const meta = [n.title, a && place(a), a && where(a)].filter(Boolean).join(' · ')
  return row('you', '▲', `n:${n.file}`, a, n.message, meta, n.at, a ? ['go', 'dismiss'] : ['dismiss'])
}

export function trayItems(
  agents: readonly Agent[],
  seen: ReadonlySet<string> = new Set(),
  dismissed: ReadonlySet<string> = new Set(),
  notes: readonly Note[] = [],
  approvals: readonly Proposal[] = [],
  now = Date.now(),
): TrayItems {
  const byLane = lanes(agents)
  const brokeSet = brokeTags()
  const buttons = settings()['approvals.trayButtons']
  const waiting = approvals.filter(onApprovals)
  const proposed = new Set(waiting.map(p => String(p.job?.id ?? '')).filter(Boolean))
  const repeats = (m: Monitor) => proposed.has(m.event?.line?.match(/\bid=(\S+)/)?.[1] ?? '')
  const asking = new Set(byLane.needs.map(a => a.id))
  const live = monitorsOf(agents).filter(m => m.state !== 'ended')
  const raised = live.filter(m => m.state === 'action' && !asking.has(m.agent.id) && !repeats(m))
  const watched = live.filter(m => m.state !== 'action')
  const rows: (Row | MonitorRow | ApprovalRow)[] = [
    ...waiting.map(p => approvalRow(p, agents, buttons)),
    ...byLane.needs.flatMap(needsRows),
    ...raised.filter(m => brokeSet.has(m.event?.tag ?? '')).map(m => raisedRow(m, brokeSet)),
    ...notes.map(n => noteRow(n, agents)),
    ...byLane.working.map(a => row('work', '✻', `w:${a.id}:${a.stateSince}`, a, a.title, `${place(a)} · ${a.cmd}`, a.stateSince, ['go'])),
    ...approvals.filter(p => !waitsOnYou(p)).map(p => handedRow(p, agents)),
    ...raised.filter(m => !brokeSet.has(m.event?.tag ?? '')).map(m => raisedRow(m, brokeSet)),
    ...watched.map(m => {
      const stale = m.state === 'stale'
      const meta = `${place(m.agent)} · ${m.description}${stale ? ` · ${t('tray.where.goneQuiet')}` : ''}`
      return monitorRow('watch', stale ? '◌' : '◉', m, m.agent, m.event?.line ?? m.description, meta, m.event?.at ?? m.startedAt)
    }),
    ...byLane.done.map(a => row('done', '✓', `d:${a.id}:${a.since}`, a, a.title, `${place(a)} · ${a.cmd}`, a.since, ['go'])),
  ]
  const items = rows.filter(it => !dismissed.has(it.id)).map(it => ({ ...it, new: it.section !== 'work' && !wasSeen(seen, it.id), age: ago(it.since, now) }))
  const count = (s: Section) => items.filter(it => it.section === s).length
  return {
    counts: { you: count('you'), broke: count('broke'), work: count('work'), watch: count('watch'), done: count('done') },
    unseen: items.some(it => it.new),
    alert: items.some(it => it.new && (it.section === 'you' || it.section === 'broke')),
    items,
  }
}

export function readNotes(now = Date.now()): Note[] {
  let files: string[] = []
  try {
    files = readdirSync(NOTES).filter(f => f.endsWith('.json'))
  } catch (err) {
    warnOnce(log, 'notes folder unreadable', err, { path: NOTES })
    return []
  }
  const notes: Note[] = []
  const most = settings()['tray.noteHours'] * 60 * 60 * 1000
  for (const file of files.sort()) {
    const path = join(NOTES, file)
    const n = readJsonFile(path, onceLogger(log), 'note skipped')
    if (n === undefined) continue
    try {
      if (typeof n !== 'object' || n === null) throw new Error('not a note')
      const { title, message, session, pane, tmux, at }: Partial<Record<keyof Note, unknown>> = n
      const when = Number(at) || 0
      if (now - when > most) unlinkSync(path)
      else
        notes.push({
          file: file.replace(/\.json$/, ''),
          title: str(title),
          message: str(message),
          session: str(session),
          pane: str(pane),
          ...(typeof tmux === 'string' ? { tmux } : {}),
          at: when,
        })
    } catch (err) {
      warnOnce(log, 'note skipped', err, { path })
    }
  }
  return notes
}

export const dropNote = (item: Pick<Row, 'id'>): void => {
  try {
    if (item.id.startsWith('n:')) unlinkSync(join(NOTES, `${item.id.slice(2)}.json`))
  } catch (err) {
    warnOnce(log, 'note not removed', err, { id: item.id })
  }
}

function readLists(path: string): JsonRecord {
  const lists = readJsonFile(path, onceLogger(log), 'tray lists unreadable')
  if (lists === undefined || isRecord(lists)) return lists ?? {}
  warnOnce(log, 'tray lists unreadable', new Error('not an object'), { path })
  return {}
}

function idsIn(lists: JsonRecord, list: TrayList): Set<string> {
  const ids = lists[list]
  return new Set(Array.isArray(ids) ? ids.filter(id => typeof id === 'string') : [])
}

export const readSet = (list: TrayList, path = TRAY): Set<string> => idsIn(readLists(path), list)

const STALE_LOCK_MS = 5000

export function updateSet(list: TrayList, change: (ids: Set<string>) => Iterable<string>, path = TRAY): void {
  withLockSync(`${path}.lock`, { staleMs: STALE_LOCK_MS, log }, () => {
    const lists = readLists(path)
    const next = { ...lists, [list]: [...change(idsIn(lists, list))] }
    writeAtomic(path, JSON.stringify(next))
  })
}

export function notified(items: readonly TrayItem[], path = TRAY): TrayItem[] {
  const fresh = items.filter(it => it.new).map(it => it.id)
  const listed = new Set(items.map(it => it.id))
  let told = readSet('notified', path)
  const changes = fresh.some(id => !told.has(id)) || [...told].some(id => !listed.has(id))
  try {
    if (changes)
      updateSet(
        'notified',
        ids => {
          told = ids
          return [...new Set([...[...ids].filter(id => listed.has(id)), ...fresh])]
        },
        path,
      )
  } catch (err) {
    warnOnce(log, 'notified not recorded', err, { path })
    return [...items]
  }
  return items.map(it => (it.new ? { ...it, notified: told.has(it.id) } : it))
}

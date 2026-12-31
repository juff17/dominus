import { readFileSync, rmSync, statSync } from 'node:fs'
import { writeAtomic } from '../../core/json.ts'
import { type Logger, errCode, logger, warnOnce } from '../../core/log.ts'
import { keepStateIn } from '../../core/state-file.ts'
import { t } from '../../core/text.ts'
import { type Backup, backUp, backupsIn, isBackupDue, problemsOf } from './backups.ts'
import { exportTo } from './export.ts'
import type { Trouble } from './import.ts'
import { type Kind, kinds as allKinds } from './kinds.ts'
import { type Difference, type Late, type Side, type Swept, lateFiles } from './late.ts'
import { oldWatchers } from './old-watchers.ts'
import { type OpenWorld, type Opened, isBeingMoved, openData } from './open.ts'
import { type Places, places } from './places.ts'
import { type SavedStore, savedStore } from './store.ts'

export type Say = (title: string, message: string) => void
type Watch = (dir: string, onChange: () => void) => { stop: () => void }

type Records = { what: string; n: number }
type DataFacts = { isInDatabase: boolean; why: string; path: string; size: number; records: Records[]; backups: Omit<Backup, 'path'>[]; unread: Trouble[]; differences: Difference[] }
type Checked = { problems: string[]; tookIn: Omit<Swept, 'troubles'> }

export type Data = {
  facts: () => DataFacts
  check: () => Checked
  exportTo: (folder: string) => number
  settle: (keep: Side) => number
  sweep: () => void
  sweepAll: () => void
  sweepWaiting: () => void
  backUp: () => Promise<void>
  tell: (say: Say) => void
  watch: (watch: Watch) => void
  close: () => void
}

export type Started = { data: Data } | { refused: string }

const WAITING: ReadonlySet<string> = new Set(['approvals', 'sent', 'approval-history', 'notes'])
const isWaiting = (k: Kind): boolean => WAITING.has(k.name)
const GIVEN_BACK: ReadonlySet<string> = new Set(['approvals', 'handoffs'])
const NOTHING: Checked = { problems: [], tookIn: { added: 0, updated: 0, removed: 0, differ: 0 } }

const noDatabase = (): never => {
  throw new Error(t('data.notes.filesTitle'))
}

function inFiles(at: Places, why: string, log: Logger): Data {
  const facts: DataFacts = { isInDatabase: false, why, path: at.folder, size: 0, records: [], backups: backupsIn(at).map(({ path: _, ...b }) => b), unread: [], differences: [] }
  return {
    facts: () => facts,
    check: () => NOTHING,
    exportTo: noDatabase,
    settle: () => 0,
    sweep: () => {},
    sweepAll: () => {},
    sweepWaiting: () => {},
    backUp: async () => {},
    tell: say => {
      if (toldBefore(at) === why) return
      say(t('data.notes.filesTitle'), t('data.notes.files', { why }))
      try {
        writeAtomic(at.told, why)
      } catch (err) {
        log.warn('what was told not saved', { path: at.told, err })
      }
    },
    watch: () => {},
    close: () => {},
  }
}

function toldBefore(at: Places): string {
  try {
    return readFileSync(at.told, 'utf8')
  } catch (err) {
    if (errCode(err) === 'ENOENT') return ''
    throw err
  }
}

type InDatabase = Extract<Opened, { in: 'database' }>

function inDatabase({ db, imported, restored }: InDatabase, { at, kinds, log, onDamage, watchers }: { at: Places; kinds: readonly Kind[]; log: Logger; onDamage: () => void; watchers: () => number[] }): Data {
  const damaged = (err: unknown): void => {
    if (isSuspect) return
    isSuspect = true
    log.error('database damaged while in use', { path: at.database, err })
    writeAtomic(at.suspect, '')
    onDamage()
  }
  let isSuspect = false
  let old: number[] = []
  const mayHaveOld = (): boolean => db.get("SELECT value FROM facts WHERE name = 'oldWatchers'")?.value !== 'none'
  const store: SavedStore = savedStore(db, kinds, { onDamage: damaged })
  const late: Late = lateFiles({ at, db, store, kinds, log, hasOldWatcher: () => old.length > 0 || mayHaveOld() })
  const found: Trouble[] = [...(imported?.troubles ?? [])]
  let say: Say | null = null
  let isRestoreTold = false
  let isLooked = false
  let isClosed = false
  const back = new Map<string, () => void>()
  const stops: (() => void)[] = []

  rmSync(at.told, { force: true })
  keepStateIn(store)
  store.onChange((kind, id) => {
    if (!old.length || !GIVEN_BACK.has(kind.name)) return
    if (!back.size) setImmediate(giveBack)
    back.set(`${kind.name} ${id}`, () => late.giveBack(kind, id))
  })

  function giveBack(): void {
    const all = [...back]
    back.clear()
    for (const [id, give] of all)
      try {
        give()
      } catch (err) {
        warnOnce(log, 'record not given to an older watcher', err, { id })
      }
  }

  function findWatchers(): void {
    if (isLooked && !old.length) return
    isLooked = true
    const had = old.length
    old = watchers()
    if (old.length !== had) log.info('older watchers running', { pids: old })
    if (had || !old.length) return
    for (const kind of kinds.filter(k => GIVEN_BACK.has(k.name))) for (const r of store.rows(kind)) late.giveBack(kind, r.id)
  }

  function take(o: Parameters<Late['sweep']>[0] = {}): Swept {
    const swept = late.sweep(o)
    found.push(...swept.troubles)
    if (say) tellNow(say)
    return swept
  }

  function tellDifferences(to: Say): void {
    const differ = late.differences()
    const key = JSON.stringify(differ.map(d => [d.kind, d.id]))
    const told = db.get("SELECT value FROM facts WHERE name = 'toldDiffer'")?.value ?? '[]'
    if (key === told) return
    if (differ.length) to(t('data.notes.differTitle', { n: differ.length }), t('data.notes.differ', { what: [...new Set(differ.map(d => d.words))].join(', ') }))
    db.run("INSERT OR REPLACE INTO facts (name, value) VALUES ('toldDiffer', ?)", key)
  }

  function tellNow(to: Say): void {
    if (restored && !isRestoreTold) {
      isRestoreTold = true
      const { backup, damaged } = restored
      const said = backup ? t('data.notes.restored', { when: new Date(backup.at).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' }) }) : t('data.notes.restoredFiles')
      to(t('data.notes.restoredTitle'), [said, damaged ? t('data.notes.kept', { path: damaged }) : ''].filter(Boolean).join(' '))
    }
    const unread = found.splice(0)
    if (unread.length) to(t('data.notes.unreadTitle', { n: unread.length }), t('data.notes.unread', { files: unread.map(x => x.path).join(', ') }))
    tellDifferences(to)
  }

  const words = new Map(kinds.map(k => [k.name, k.words]))
  return {
    facts: () => ({
      isInDatabase: true,
      why: '',
      path: at.database,
      size: statSync(at.database).size,
      records: [...store.counts()].map(([kind, n]) => ({ what: words.get(kind) ?? kind, n })),
      backups: backupsIn(at).map(({ path: _, ...b }) => b),
      unread: db.all('SELECT path, problem, copy FROM files WHERE problem IS NOT NULL ORDER BY path').map(r => ({ path: String(r.path), err: String(r.problem), copy: String(r.copy ?? '') })),
      differences: late.differences(),
    }),
    check: () => {
      const { troubles: _, ...tookIn } = take({ isThorough: true })
      return { problems: db.problems(), tookIn }
    },
    exportTo: folder => exportTo(folder, { store, kinds, log }),
    settle: late.settle,
    sweep: () => {
      findWatchers()
      take()
      const now = old.length ? 'some' : 'none'
      if ((now === 'none') === mayHaveOld()) db.run("INSERT OR REPLACE INTO facts (name, value) VALUES ('oldWatchers', ?)", now)
    },
    sweepAll: () => void take(),
    sweepWaiting: () => void take({ which: isWaiting }),
    backUp: async () => {
      if (!isBackupDue(at)) return
      late.forgetReplaced()
      const { path } = await backUp(db, at, log)
      const problems = problemsOf(path)
      if (!problems.length) return
      rmSync(path, { force: true })
      damaged(new Error(problems[0]))
    },
    tell: to => {
      say = to
      tellNow(to)
    },
    watch: watch => {
      for (const kind of kinds) if (kind.name === 'approvals' || kind.name === 'notes') stops.push(watch(kind.path, () => take({ which: isWaiting })).stop)
    },
    close: () => {
      if (isClosed) return
      isClosed = true
      for (const stop of stops) stop()
      try {
        giveBack()
        db.close()
      } catch (err) {
        log.warn('database not closed', { path: at.database, err })
      }
    },
  }
}

type StartWorld = Partial<OpenWorld> & { onDamage?: () => void; watchers?: () => number[] }

export async function startData({ at = places(), kinds = allKinds(), log = logger('data'), onDamage = () => {}, watchers, ...rest }: StartWorld = {}): Promise<Started> {
  if (isBeingMoved(at)) return { refused: t('data.why.moving') }
  const opened = await openData({ at, kinds, log, ...rest })
  if (opened.in === 'nothing') return { refused: opened.why }
  if (opened.in === 'files') {
    log.warn('saving to files', { why: opened.why })
    return { data: inFiles(at, opened.why, log) }
  }
  const data = inDatabase(opened, { at, kinds, log, onDamage, watchers: watchers ?? (() => oldWatchers(at.folder)) })
  data.sweepAll()
  return { data }
}

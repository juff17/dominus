import { readFileSync, rmSync, statSync } from 'node:fs'
import { writeAtomic } from '../../core/json.ts'
import { type Logger, errCode, errorMessage, logger, warnOnce } from '../../core/log.ts'
import { keepStateIn } from '../../core/state-file.ts'
import { t } from '../../core/text.ts'
import { type Backup, backUp, backupsIn, isBackupDue, problemsOf } from './backups.ts'
import { exportTo } from './export.ts'
import type { Trouble } from './import.ts'
import { type Kind, kinds as allKinds } from './kinds.ts'
import { type Difference, type Late, type Settled, type Side, type Swept, lateFiles } from './late.ts'
import { oldWatchers } from './old-watchers.ts'
import { type OpenWorld, type Opened, isBeingMoved, openData } from './open.ts'
import { type Places, places } from './places.ts'
import { Fact, type RestoredFrom, dropFact, factOf, setFact } from './restored.ts'
import { type SavedStore, savedStore } from './store.ts'

export type Say = (title: string, message: string) => void
type Watch = (dir: string, onChange: () => void) => { stop: () => void }

type Records = { what: string; n: number }
type DataFacts = { isInDatabase: boolean; why: string; path: string; size: number; records: Records[]; backups: Omit<Backup, 'path'>[]; backupError: string; unread: Trouble[]; differences: Difference[] }
type Checked = { problems: string[]; failed: string[]; tookIn: Pick<Swept, 'added' | 'updated' | 'removed' | 'differ'> }

export type Data = {
  facts: () => DataFacts
  check: () => Checked
  exportTo: (folder: string) => number
  settle: (keep: Side) => Settled
  sweep: () => void
  sweepAll: () => void
  sweepWaiting: () => void
  backUp: () => Promise<void>
  tell: (say: Say) => void
  watch: (watch: Watch) => void
  hasOldWatchers: () => boolean
  close: () => void
}

export type Started = { data: Data } | { refused: string }

const WAITING: ReadonlySet<string> = new Set(['approvals', 'sent', 'approval-history', 'notes'])
const isWaiting = (k: Kind): boolean => WAITING.has(k.name)
const GIVEN_BACK: ReadonlySet<string> = new Set(['approvals', 'handoffs'])
const NOTHING: Checked = { problems: [], failed: [], tookIn: { added: 0, updated: 0, removed: 0, differ: 0 } }

const BACKUP_LATE_MS = 2 * 24 * 3600_000
const dateOf = (at: number): string => new Date(at).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })

const noDatabase = (): never => {
  throw new Error(t('data.notes.filesTitle'))
}

function inFiles(at: Places, why: string, log: Logger): Data {
  const facts: DataFacts = { isInDatabase: false, why, path: at.folder, size: 0, records: [], backups: backupsIn(at).map(({ path: _, ...b }) => b), backupError: '', unread: [], differences: [] }
  return {
    facts: () => facts,
    check: () => NOTHING,
    exportTo: noDatabase,
    settle: () => ({ n: 0, kept: 0 }),
    sweep: () => {},
    sweepAll: () => {},
    sweepWaiting: () => {},
    backUp: async () => {},
    tell: say => {
      if (toldBefore(at) === why) return
      try {
        say(t('data.notes.filesTitle'), t('data.notes.files', { why }))
        writeAtomic(at.told, why)
      } catch (err) {
        log.warn('what was told not saved', { path: at.told, err })
      }
    },
    watch: () => {},
    hasOldWatchers: () => false,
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

function inDatabase({ db, imported }: InDatabase, { at, kinds, log, onDamage, watchers }: { at: Places; kinds: readonly Kind[]; log: Logger; onDamage: () => void; watchers: () => number[] }): Data {
  const damaged = (err: unknown): void => {
    if (isSuspect) return
    isSuspect = true
    log.error('database damaged while in use', { path: at.database, err })
    try {
      writeAtomic(at.suspect, '')
    } catch (failed) {
      log.error('damage not marked', { path: at.suspect, err: failed })
    }
    onDamage()
  }
  let isSuspect = false
  let old: number[] = []
  const mayHaveOld = (): boolean => factOf(db, Fact.OldWatchers) !== 'none'
  const store: SavedStore = savedStore(db, kinds, { onDamage: damaged })
  const late: Late = lateFiles({ at, db, store, kinds, log, hasOldWatcher: () => old.length > 0 || mayHaveOld() })
  let found: Trouble[] = [...(imported?.troubles ?? [])]
  let say: Say | null = null
  let backupError = ''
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

  function giveAllBack(): void {
    for (const kind of kinds.filter(k => GIVEN_BACK.has(k.name))) late.giveAllBack(kind)
  }

  function findWatchers(): void {
    if (isLooked && !old.length) return
    isLooked = true
    const had = old.length
    old = watchers()
    if (old.length !== had) log.info('older watchers running', { pids: old })
    if (had || !old.length) return
    giveAllBack()
  }

  function take(o: Parameters<Late['sweep']>[0] = {}): Swept {
    const swept = late.sweep(o)
    found.push(...swept.troubles)
    if (say) tellNow(say)
    return swept
  }

  function note(to: Say, [title, message]: readonly [string, string], after: () => void): void {
    try {
      to(title, message)
      after()
    } catch (err) {
      log.error('data note not written', { title, err })
    }
  }

  function tellDifferences(to: Say): void {
    const differ = late.differences()
    const keys = differ.map(d => JSON.stringify([d.kind, d.id]))
    const key = `[${keys.join(',')}]`
    const was = factOf(db, Fact.ToldDiffer) ?? '[]'
    if (key === was) return
    const told = new Set((JSON.parse(was) as unknown[]).map(x => JSON.stringify(x)))
    if (keys.every(k => told.has(k))) return void setFact(db, Fact.ToldDiffer, key)
    const what = [...new Set(differ.map(d => d.words))].join(', ')
    note(to, [t('data.notes.differTitle', { n: differ.length }), t('data.notes.differ', { what })], () => setFact(db, Fact.ToldDiffer, key))
  }

  function tellRestored(to: Say): void {
    const saved = factOf(db, Fact.Restored)
    if (!saved) return
    const { at: when, damaged: aside } = JSON.parse(saved) as RestoredFrom
    const from = when === null ? t('data.notes.restoredFiles') : t('data.notes.restored', { when: dateOf(when) })
    note(to, [t('data.notes.restoredTitle'), [from, aside ? t('data.notes.kept', { path: aside }) : ''].filter(Boolean).join(' ')], () => dropFact(db, Fact.Restored))
  }

  function tellNow(to: Say): void {
    tellRestored(to)
    if (found.length)
      note(to, [t('data.notes.unreadTitle', { n: found.length }), t('data.notes.unread', { files: found.map(x => x.path).join(', ') })], () => {
        found = []
      })
    tellDifferences(to)
  }

  function backupFailed(err: unknown): void {
    backupError = errorMessage(err)
    log.error('data not backed up', { path: at.backups, err })
    const newest = backupsIn(at)[0]?.at ?? 0
    const since = newest || Number(factOf(db, Fact.ImportedAt) ?? 0)
    if (!say || Date.now() - since < BACKUP_LATE_MS || factOf(db, Fact.ToldBackup)) return
    const message = newest ? t('data.notes.backup', { when: dateOf(newest), err: backupError }) : t('data.notes.backupNone', { err: backupError })
    note(say, [t('data.notes.backupTitle'), message], () => setFact(db, Fact.ToldBackup, 'yes'))
  }

  async function backUpNow(): Promise<void> {
    late.forgetReplaced()
    const { path } = await backUp(db, at, log)
    const problems = problemsOf(path)
    if (problems.length) {
      rmSync(path, { force: true })
      damaged(new Error(problems[0]))
      throw new Error(problems[0])
    }
    backupError = ''
    dropFact(db, Fact.ToldBackup)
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
      backupError,
      unread: db.all('SELECT path, problem, copy FROM files WHERE problem IS NOT NULL ORDER BY path').map(r => ({ path: String(r.path), err: String(r.problem), copy: String(r.copy ?? '') })),
      differences: late.differences(),
    }),
    check: () => {
      const { added, updated, removed, differ, failed } = take({ isThorough: true })
      return { problems: db.problems(), failed, tookIn: { added, updated, removed, differ } }
    },
    exportTo: folder => exportTo(folder, { store, kinds, log }),
    settle: late.settle,
    sweep: () => {
      const had = factOf(db, Fact.OldWatchers)
      findWatchers()
      take()
      const now = old.length ? 'some' : 'none'
      if (now === had) return
      if (had === 'some') giveAllBack()
      setFact(db, Fact.OldWatchers, now)
    },
    sweepAll: () => void take(),
    sweepWaiting: () => void take({ which: isWaiting }),
    backUp: async () => {
      if (!isBackupDue(at)) return
      try {
        await backUpNow()
      } catch (err) {
        backupFailed(err)
      }
    },
    tell: to => {
      say = to
      tellNow(to)
    },
    watch: watch => {
      for (const kind of kinds) if (kind.name === 'approvals' || kind.name === 'notes') stops.push(watch(kind.path, () => take({ which: isWaiting })).stop)
    },
    hasOldWatchers: () => old.length > 0,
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
  if (isBeingMoved(at)) return { refused: t('data.why.moving', { path: at.busy }) }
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

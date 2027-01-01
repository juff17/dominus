import { existsSync, statSync, unlinkSync } from 'node:fs'
import { basename, join } from 'node:path'
import type { Database } from '../../core/database.ts'
import { replaceFile } from '../../core/json.ts'
import { type Logger, errCode, warnOnce } from '../../core/log.ts'
import { type OnDisk, type Stat, UNREAD, pathsOf, readOne, stampFrom, statOf } from './files.ts'
import { type Trouble, noteTaken, setAside } from './import.ts'
import { HEAD, type Kind, type Piece, isFolder, joined, sumOf } from './kinds.ts'
import { goesOut, hasTries, held, keepingTries, sentOf } from './outgoing.ts'
import type { Places } from './places.ts'
import { Fact, dropFact, factOf } from './restored.ts'
import type { SavedStore } from './store.ts'

const Why = { Newer: 'an older version of Dominus changed it', Removed: 'an older version of Dominus removed it', Older: 'changed on both sides, and this one was not used', Gone: 'changed after it was removed here' } as const
type Why = (typeof Why)[keyof typeof Why]

export type Swept = { added: number; updated: number; removed: number; differ: number; aside: number; troubles: Trouble[]; failed: string[] }
export type Difference = { kind: string; words: string; id: string; at: number }
export type Settled = { n: number; kept: number }
export type Side = 'files' | 'database'

export type Late = {
  sweep: (o?: { which?: (kind: Kind) => boolean; isThorough?: boolean }) => Swept
  differences: () => Difference[]
  settle: (keep: Side) => Settled
  giveBack: (kind: Kind, id: string) => void
  giveAllBack: (kind: Kind) => void
  forgetReplaced: () => void
}

type LateWorld = { at: Places; db: Database; store: SavedStore; kinds: readonly Kind[]; log: Logger; now?: () => number; hasOldWatcher?: () => boolean }

const SAME_TICK_MS = 100
const REPLACED_KEPT_MS = 90 * 24 * 3600_000
const FOLLOWS_REMOVALS = 'approvals'

export const textIn = (kind: Kind, value: unknown): string => `${JSON.stringify(value, null, kind.pretty ? 2 : undefined)}\n`

export function lateFiles({ at, db, store, kinds, log, now = Date.now, hasOldWatcher = () => false }: LateWorld): Late {
  const looked = new Map<string, string>()

  const takenSum = (kind: Kind, id: string): string | undefined => db.get('SELECT sum FROM taken WHERE kind = ? AND id = ?', kind.name, id)?.sum as string | undefined
  const stampOf = (path: string): string | undefined => db.get('SELECT stamp FROM files WHERE path = ?', path)?.stamp as string | undefined
  const problemOf = (path: string): unknown => db.get('SELECT problem FROM files WHERE path = ?', path)?.problem
  const replace = (kind: Kind, id: string, why: Why, body: string | null): void => void db.run('INSERT INTO replaced (kind, id, at, why, body) VALUES (?, ?, ?, ?, ?)', kind.name, id, now(), why, body)

  const safe = (kind: Kind, body: string | null): string | null => (factOf(db, Fact.HoldLate) ? held(kind, body, now()) : body)

  function keepAside(kind: Kind, id: string, why: Why, body: string | null, swept: Swept): void {
    replace(kind, id, why, body)
    swept.aside++
  }

  function takeOver(kind: Kind, piece: Piece, fileAt: number, swept: Swept, ours: string | null): void {
    replace(kind, piece.id, Why.Newer, ours)
    store.put(kind, { ...piece, body: keepingTries(safe(kind, piece.body), ours) }, fileAt)
    swept.updated++
  }

  function differ(kind: Kind, piece: Piece, fileAt: number, swept: Swept, ours: string | null): void {
    const [here, there] = [sentOf(kind, ours), sentOf(kind, piece.body)]
    if (there > here) return void takeOver(kind, piece, fileAt, swept, ours)
    if (here || !kind.isAsked || (piece.id === HEAD && kind.shape.as !== 'whole')) return void keepAside(kind, piece.id, Why.Older, piece.body, swept)
    db.run('INSERT OR REPLACE INTO differences (kind, id, at, body) VALUES (?, ?, ?, ?)', kind.name, piece.id, now(), safe(kind, piece.body))
    swept.differ++
  }

  function takeMark(kind: Kind, id: string, seenAt: number, swept: Swept): void {
    const had = store.row(kind, id)
    if (had && had.at >= seenAt) return
    store.put(kind, { id, body: null }, seenAt)
    if (had) swept.updated++
    else swept.added++
  }

  function take(kind: Kind, piece: Piece, fileAt: number, swept: Swept): void {
    if (kind.shape.as === 'marks') return void takeMark(kind, piece.id, fileAt, swept)
    const base = takenSum(kind, piece.id)
    const sum = sumOf(piece.body)
    if (sum === base) return
    const had = store.row(kind, piece.id)
    if (!had && base === undefined) {
      store.put(kind, { ...piece, body: safe(kind, piece.body) }, fileAt)
      swept.added++
      return
    }
    if (!had) return void keepAside(kind, piece.id, Why.Gone, piece.body, swept)
    const ours = sumOf(had.body)
    if (ours === sum) return
    if (ours !== base) return void differ(kind, piece, fileAt, swept, had.body)
    takeOver(kind, piece, fileAt, swept, had.body)
  }

  function takeLines(kind: Kind, pieces: readonly Piece[], fileAt: number, swept: Swept): void {
    const had = new Set(store.rows(kind).map(r => sumOf(r.body)))
    const seen = new Set(db.all('SELECT sum FROM taken WHERE kind = ?', kind.name).map(r => String(r.sum)))
    for (const p of pieces) {
      const sum = sumOf(p.body)
      if (had.has(sum) || seen.has(sum)) continue
      const n = Number(db.get('SELECT coalesce(max(pos), 0) + 1 AS n FROM records WHERE kind = ?', kind.name)?.n)
      store.put(kind, { id: `l:${n}`, body: p.body }, fileAt, n)
      swept.added++
    }
  }

  function takeFile(kind: Kind, file: OnDisk, swept: Swept): void {
    if (file.problem && stampOf(file.path) === UNREAD && problemOf(file.path) === file.problem.err) return
    const trouble = setAside(at, file, log, now())
    if (trouble) swept.troubles.push(trouble)
    if (kind.shape.as === 'lines') takeLines(kind, file.pieces, file.at, swept)
    else for (const piece of file.pieces) take(kind, piece, file.at, swept)
    if (!trouble) noticeRemovals(kind, file, swept)
    noteTaken(db, kind, file, trouble)
  }

  function noticeRemovals(kind: Kind, file: OnDisk, swept: Swept): void {
    if (!kind.asksRemoval) return
    const there = new Set(file.pieces.map(p => p.id))
    for (const { id, sum } of db.all('SELECT id, sum FROM taken WHERE kind = ?', kind.name) as { id: string; sum: string }[]) {
      if (there.has(id)) continue
      db.run('DELETE FROM taken WHERE kind = ? AND id = ?', kind.name, id)
      const had = store.row(kind, id)
      if (!had || sumOf(had.body) !== sum || !kind.asksRemoval(JSON.parse(had.body ?? 'null'))) continue
      db.run('INSERT OR REPLACE INTO differences (kind, id, at, body) VALUES (?, ?, ?, NULL)', kind.name, id, now())
      swept.differ++
    }
  }

  function seenStamp(path: string): string | undefined {
    let stamp: string | undefined
    try {
      stamp = statOf(path)?.stamp
    } catch (err) {
      warnOnce(log, 'old file not looked at', err, { path })
    }
    return stamp
  }

  function hasOlderRun(): boolean {
    if (hasOldWatcher()) return true
    return kinds.some(k => {
      const stamp = isFolder(k) ? undefined : seenStamp(k.path)
      return stamp !== undefined && stamp !== stampOf(k.path)
    })
  }

  function followRemovals(kind: Kind, there: ReadonlySet<string>, swept: Swept, isTheirs: boolean): void {
    if (kind.name !== FOLLOWS_REMOVALS || !existsSync(kind.path)) return
    for (const { path } of db.all('SELECT path FROM files WHERE kind = ?', kind.name) as { path: string }[]) {
      if (there.has(path)) continue
      const id = basename(path)
      const had = store.row(kind, id)
      db.run('DELETE FROM files WHERE path = ?', path)
      if (!isTheirs || !had || sumOf(had.body) !== takenSum(kind, id)) continue
      replace(kind, id, Why.Removed, had.body)
      const settled = kinds.find(k => k.name === kind.settlesTo)
      if (settled && hasTries(had.body)) store.put(settled, { id, body: keepingTries(had.body, store.row(settled, id)?.body) }, had.at)
      store.drop(kind, id)
      swept.removed++
    }
  }

  function isUntouched(kind: Kind): boolean {
    if (!isFolder(kind)) return false
    const st = statSync(kind.path, { throwIfNoEntry: false })
    const stamp = st ? `${st.ino}:${st.mtimeMs}` : ''
    if (looked.get(kind.path) === stamp) return true
    if (!st || now() - st.mtimeMs > SAME_TICK_MS) looked.set(kind.path, stamp)
    return false
  }

  function sweepKind(kind: Kind, swept: Swept, isTheirs: boolean): void {
    if (isUntouched(kind)) return
    const paths = pathsOf(kind)
    if (isFolder(kind)) db.run('DELETE FROM files WHERE path = ?', kind.path)
    const changed = paths.flatMap((path): Stat[] => {
      const stat = statOf(path)
      return stat && stat.stamp !== stampOf(path) ? [stat] : []
    })
    if (!changed.length && kind.name !== FOLLOWS_REMOVALS) return
    const files = changed.map(stat => readOne(kind, stat))
    store.together(() => {
      for (const file of files) takeFile(kind, file, swept)
      followRemovals(kind, new Set(paths), swept, isTheirs)
    })
  }

  function settleOne(kind: Kind, id: string, theirs: string | null, keep: Side): Settled {
    const ours = store.row(kind, id)
    const here = ours ? sentOf(kind, ours.body) : 0
    if (!ours || keep === 'database' || (here && here >= sentOf(kind, theirs))) {
      if (theirs !== null) replace(kind, id, ours ? Why.Older : Why.Gone, theirs)
      return { n: Number(ours !== undefined && keep === 'database'), kept: Number(ours !== undefined && keep === 'files') }
    }
    replace(kind, id, Why.Older, ours.body)
    if (theirs === null) store.drop(kind, id)
    else store.put(kind, { id, body: keepingTries(theirs, ours.body) }, now())
    return { n: 1, kept: 0 }
  }

  function giveBack(kind: Kind, id: string): void {
    const path = isFolder(kind) ? join(kind.path, id) : kind.path
    const stat = statOf(path)
    if ((stat && stat.stamp !== stampOf(path)) || problemOf(path)) return
    const pieces = isFolder(kind) ? [store.row(kind, id)].filter(p => p !== undefined) : store.rows(kind)
    if (!pieces.length) {
      try {
        unlinkSync(path)
      } catch (err) {
        if (errCode(err) !== 'ENOENT') throw err
      }
      db.run('DELETE FROM files WHERE path = ?', path)
      return
    }
    const written = replaceFile(path, textIn(kind, isFolder(kind) ? JSON.parse(pieces[0].body ?? 'null') : joined(kind.shape, pieces)))
    noteTaken(db, kind, { path, stamp: stampFrom(written), pieces })
  }

  return {
    sweep: ({ which = () => true, isThorough = false } = {}) => {
      if (isThorough) looked.clear()
      const swept: Swept = { added: 0, updated: 0, removed: 0, differ: 0, aside: 0, troubles: [], failed: [] }
      const isTheirs = hasOlderRun()
      for (const kind of kinds.filter(which)) {
        try {
          sweepKind(kind, swept, isTheirs)
        } catch (err) {
          looked.delete(kind.path)
          swept.failed.push(kind.path)
          warnOnce(log, 'late files not taken in', err, { path: kind.path })
        }
      }
      if (factOf(db, Fact.HoldLate) && kinds.filter(goesOut).every(k => which(k) && !swept.failed.includes(k.path))) dropFact(db, Fact.HoldLate)
      const { troubles, failed, ...n } = swept
      if (Object.values(n).some(Boolean)) log.info('late files taken in', { ...n, unread: troubles.length, failed: failed.length })
      return swept
    },
    differences: () => {
      const words = new Map(kinds.map(k => [k.name, k.words]))
      return db.all('SELECT kind, id, at FROM differences AS d WHERE EXISTS (SELECT 1 FROM records AS r WHERE r.kind = d.kind AND r.id = d.id) ORDER BY kind, id').map(r => ({ kind: String(r.kind), words: words.get(String(r.kind)) ?? '', id: String(r.id), at: Number(r.at) }))
    },
    settle: keep =>
      store.together(() => {
        const done: Settled = { n: 0, kept: 0 }
        for (const r of db.all('SELECT kind, id, body FROM differences')) {
          const kind = kinds.find(k => k.name === r.kind)
          if (!kind) continue
          const { n, kept } = settleOne(kind, String(r.id), r.body === null ? null : String(r.body), keep)
          done.n += n
          done.kept += kept
        }
        db.run('DELETE FROM differences')
        log.info('differences settled', { keep, ...done })
        return done
      }),
    forgetReplaced: () => void db.run('DELETE FROM replaced WHERE at < ?', now() - REPLACED_KEPT_MS),
    giveBack,
    giveAllBack: kind => {
      const files = db.all('SELECT path FROM files WHERE kind = ?', kind.name).map(r => basename(String(r.path)))
      const ids = isFolder(kind) ? new Set([...store.rows(kind).map(r => r.id), ...files]) : [HEAD]
      for (const id of ids) giveBack(kind, id)
    },
  }
}

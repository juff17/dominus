import { existsSync, statSync, unlinkSync } from 'node:fs'
import { basename, join } from 'node:path'
import type { Database } from '../../core/database.ts'
import { writeAtomic } from '../../core/json.ts'
import { type Logger, errCode, warnOnce } from '../../core/log.ts'
import { type OnDisk, type Stat, pathsOf, readOne, statOf } from './files.ts'
import { type Trouble, noteTaken, setAside } from './import.ts'
import { HEAD, type Kind, type Piece, isFolder, joined, sumOf } from './kinds.ts'
import type { Places } from './places.ts'
import type { SavedStore } from './store.ts'

const Why = { Newer: 'an older version of Dominus changed it', Removed: 'an older version of Dominus removed it', Older: 'changed on both sides, and this one was not used', Gone: 'changed after it was removed here' } as const
type Why = (typeof Why)[keyof typeof Why]

export type Swept = { added: number; updated: number; removed: number; differ: number; troubles: Trouble[] }
export type Difference = { kind: string; words: string; id: string; at: number }
export type Side = 'files' | 'database'

export type Late = {
  sweep: (o?: { which?: (kind: Kind) => boolean; isThorough?: boolean }) => Swept
  differences: () => Difference[]
  settle: (keep: Side) => number
  giveBack: (kind: Kind, id: string) => void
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
  const replace = (kind: Kind, id: string, why: Why, body: string | null): void => void db.run('INSERT INTO replaced (kind, id, at, why, body) VALUES (?, ?, ?, ?, ?)', kind.name, id, now(), why, body)

  function differ(kind: Kind, piece: Piece, swept: Swept): void {
    if (!kind.isAsked || (piece.id === HEAD && kind.shape.as !== 'whole')) return void replace(kind, piece.id, Why.Older, piece.body)
    db.run('INSERT OR REPLACE INTO differences (kind, id, at, body) VALUES (?, ?, ?, ?)', kind.name, piece.id, now(), piece.body)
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
      store.put(kind, piece, fileAt)
      swept.added++
      return
    }
    if (!had) return void replace(kind, piece.id, Why.Gone, piece.body)
    const ours = sumOf(had.body)
    if (ours === sum) return
    if (ours !== base) return void differ(kind, piece, swept)
    replace(kind, piece.id, Why.Newer, had.body)
    store.put(kind, piece, fileAt)
    swept.updated++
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
    const trouble = setAside(at, file, log, now())
    if (trouble) swept.troubles.push(trouble)
    if (kind.shape.as === 'lines') takeLines(kind, file.pieces, file.at, swept)
    else for (const piece of file.pieces) take(kind, piece, file.at, swept)
    noteTaken(db, kind, file, trouble)
  }

  function hasOlderRun(): boolean {
    if (hasOldWatcher()) return true
    return kinds.some(k => {
      const stamp = isFolder(k) ? undefined : statOf(k.path)?.stamp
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
    const changed = paths.flatMap((path): Stat[] => {
      const stat = statOf(path)
      return stat && stat.stamp !== stampOf(path) ? [stat] : []
    })
    if (!changed.length && kind.name !== FOLLOWS_REMOVALS) return
    const files = changed.map(stat => readOne(kind, stat))
    db.together(() => {
      for (const file of files) takeFile(kind, file, swept)
      followRemovals(kind, new Set(paths), swept, isTheirs)
    })
  }

  return {
    sweep: ({ which = () => true, isThorough = false } = {}) => {
      if (isThorough) looked.clear()
      const swept: Swept = { added: 0, updated: 0, removed: 0, differ: 0, troubles: [] }
      const isTheirs = hasOlderRun()
      for (const kind of kinds.filter(which)) {
        try {
          sweepKind(kind, swept, isTheirs)
        } catch (err) {
          looked.delete(kind.path)
          warnOnce(log, 'late files not taken in', err, { path: kind.path })
        }
      }
      const { troubles, ...n } = swept
      if (Object.values(n).some(Boolean)) log.info('late files taken in', { ...n, unread: troubles.length })
      return swept
    },
    differences: () => {
      const words = new Map(kinds.map(k => [k.name, k.words]))
      return db.all('SELECT kind, id, at FROM differences ORDER BY kind, id').map(r => ({ kind: String(r.kind), words: words.get(String(r.kind)) ?? '', id: String(r.id), at: Number(r.at) }))
    },
    settle: keep =>
      db.together(() => {
        const all = db.all('SELECT kind, id, at, body FROM differences')
        for (const r of all) {
          const kind = kinds.find(k => k.name === r.kind)
          if (!kind) continue
          const theirs = { id: String(r.id), body: r.body === null ? null : String(r.body) }
          const ours = store.row(kind, theirs.id)
          replace(kind, theirs.id, Why.Older, keep === 'files' ? (ours?.body ?? null) : theirs.body)
          if (keep === 'files') store.put(kind, theirs, now())
        }
        db.run('DELETE FROM differences')
        log.info('differences settled', { keep, n: all.length })
        return all.length
      }),
    forgetReplaced: () => void db.run('DELETE FROM replaced WHERE at < ?', now() - REPLACED_KEPT_MS),
    giveBack: (kind, id) => {
      const path = isFolder(kind) ? join(kind.path, id) : kind.path
      const stat = statOf(path)
      if (stat && stat.stamp !== stampOf(path)) return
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
      writeAtomic(path, textIn(kind, isFolder(kind) ? JSON.parse(pieces[0].body ?? 'null') : joined(kind.shape, pieces)))
      const now = statOf(path)
      if (now) noteTaken(db, kind, { path, stamp: now.stamp, pieces })
    },
  }
}

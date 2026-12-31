import { type Database, type Row, isDamaged } from '../../core/database.ts'
import type { JsonRead } from '../../core/json.ts'
import type { Folder, Lines, StateStore, Whole } from '../../core/state-file.ts'
import layout from './layout.json' with { type: 'json' }
import { type Kind, type Piece, isFolder, joined, linePieces, split } from './kinds.ts'

export const LAYOUT = layout.layout
export const TABLES = `
CREATE TABLE records (kind TEXT NOT NULL, id TEXT NOT NULL, rev INTEGER NOT NULL, at REAL NOT NULL, pos REAL NOT NULL, body TEXT, PRIMARY KEY (kind, id));
CREATE INDEX records_in_order ON records (kind, pos);
CREATE TABLE files (path TEXT PRIMARY KEY, kind TEXT NOT NULL, stamp TEXT NOT NULL, problem TEXT, copy TEXT) WITHOUT ROWID;
CREATE TABLE taken (kind TEXT NOT NULL, id TEXT NOT NULL, sum TEXT NOT NULL, PRIMARY KEY (kind, id)) WITHOUT ROWID;
CREATE TABLE replaced (n INTEGER PRIMARY KEY, kind TEXT NOT NULL, id TEXT NOT NULL, at REAL NOT NULL, why TEXT NOT NULL, body TEXT);
CREATE TABLE differences (kind TEXT NOT NULL, id TEXT NOT NULL, at REAL NOT NULL, body TEXT, PRIMARY KEY (kind, id)) WITHOUT ROWID;
CREATE TABLE facts (name TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
`

export type Saved = { id: string; at: number; pos: number; body: string | null }
type Changed = (kind: Kind, id: string) => void

export type SavedStore = StateStore & {
  rows: (kind: Pick<Kind, 'name'>) => Saved[]
  row: (kind: Pick<Kind, 'name'>, id: string) => Saved | undefined
  put: (kind: Kind, piece: Piece, at: number, pos?: number) => void
  drop: (kind: Kind, id: string) => boolean
  counts: () => Map<string, number>
  onChange: (fn: Changed) => void
}

const MOST_HELD = 4 * 1024 * 1024

const missing = (): JsonRead => ({ found: false, missing: true, err: Object.assign(new Error('nothing is saved'), { code: 'ENOENT' }) })
const savedOf = (r: Row): Saved => ({ id: String(r.id), at: Number(r.at), pos: Number(r.pos), body: r.body === null ? null : String(r.body) })

function places(had: ReadonlyMap<string, number>, ids: readonly string[]): number[] {
  const known = ids.flatMap(id => had.get(id) ?? [])
  const isKept = known.every((pos, i) => i === 0 || pos > known[i - 1])
  if (!isKept) return ids.map((_, i) => i + 1)
  const out = ids.map(id => had.get(id))
  for (let from = 0; from < out.length; from++) {
    if (out[from] !== undefined) continue
    let to = from
    while (to < out.length && out[to] === undefined) to++
    const n = to - from
    const before = from > 0 ? out[from - 1] : undefined
    const after = out[to]
    const step = before !== undefined && after !== undefined ? (after - before) / (n + 1) : 1
    const first = before !== undefined ? before + step : after !== undefined ? after - n : 1
    for (let i = 0; i < n; i++) out[from + i] = first + i * step
  }
  const all = out as number[]
  return all.every((pos, i) => i === 0 || pos > all[i - 1]) ? all : ids.map((_, i) => i + 1)
}

export function savedStore(db: Database, all: readonly Kind[], { now = Date.now, onDamage = () => {} }: { now?: () => number; onDamage?: (err: unknown) => void } = {}): SavedStore {
  const byPath = new Map(all.map(k => [k.path, k]))
  const listeners: Changed[] = []
  const opened = now().toString(36)
  const changes = new Map<string, number>()
  let rev = Math.max(now(), Number(db.get('SELECT max(rev) AS rev FROM records')?.rev ?? 0))

  function told(err: unknown): never {
    if (isDamaged(err)) onDamage(err)
    throw err
  }
  function guarded<A extends unknown[], T>(fn: (...given: A) => T): (...given: A) => T {
    return (...given) => {
      try {
        return fn(...given)
      } catch (err) {
        return told(err)
      }
    }
  }

  const held = new Map<string, { all: Map<string, Saved>; end: number }>()
  const rows = guarded((kind: Pick<Kind, 'name'>): Saved[] => {
    const had = held.get(kind.name)
    if (had) return [...had.all.values()]
    const found = db.all('SELECT id, at, pos, body FROM records WHERE kind = ? ORDER BY pos', kind.name).map(savedOf)
    if (found.reduce((n, r) => n + (r.body?.length ?? 0), 0) <= MOST_HELD) held.set(kind.name, { all: new Map(found.map(r => [r.id, r])), end: found.at(-1)?.pos ?? 0 })
    return found
  })
  function hold(kind: Kind, saved: Saved): void {
    const had = held.get(kind.name)
    if (!had) return
    const was = had.all.get(saved.id)
    if (was ? was.pos !== saved.pos : saved.pos <= had.end) return void held.delete(kind.name)
    had.all.set(saved.id, saved)
    had.end = Math.max(had.end, saved.pos)
  }
  const row = guarded((kind: Pick<Kind, 'name'>, id: string): Saved | undefined => {
    const r = db.get('SELECT id, at, pos, body FROM records WHERE kind = ? AND id = ?', kind.name, id)
    return r && savedOf(r)
  })
  const last = (kind: Kind): number => Number(db.get('SELECT max(pos) AS pos FROM records WHERE kind = ?', kind.name)?.pos ?? 0)
  const changed = (kind: Kind, id: string): void => {
    changes.set(kind.name, (changes.get(kind.name) ?? 0) + 1)
    for (const fn of listeners) fn(kind, id)
  }

  const put = guarded((kind: Kind, { id, body }: Piece, at: number, given?: number): void => {
    const pos = given ?? row(kind, id)?.pos ?? last(kind) + 1
    db.run(
      'INSERT INTO records (kind, id, rev, at, pos, body) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (kind, id) DO UPDATE SET rev = excluded.rev, at = excluded.at, pos = excluded.pos, body = excluded.body',
      kind.name,
      id,
      ++rev,
      at,
      pos,
      body,
    )
    hold(kind, { id, at, pos, body })
    changed(kind, id)
  })
  const drop = guarded((kind: Kind, id: string): boolean => {
    const isThere = db.run('DELETE FROM records WHERE kind = ? AND id = ?', kind.name, id) > 0
    held.get(kind.name)?.all.delete(id)
    if (isThere) changed(kind, id)
    return isThere
  })

  function writeWhole(kind: Kind, value: unknown): void {
    const had = new Map(rows(kind).map(r => [r.id, r]))
    const pieces = split(kind.shape, value)
    const pos = places(new Map([...had].map(([id, r]) => [id, r.pos])), pieces.map(p => p.id))
    const at = now()
    for (const [i, piece] of pieces.entries()) {
      const was = had.get(piece.id)
      if (was?.body !== piece.body || was.pos !== pos[i]) put(kind, piece, at, pos[i])
      had.delete(piece.id)
    }
    for (const id of had.keys()) drop(kind, id)
  }

  function together<T>(fn: () => T): T {
    try {
      return db.together(fn)
    } catch (err) {
      held.clear()
      return told(err)
    }
  }

  const versionOf = (kind: Kind): string => `${opened}:${changes.get(kind.name) ?? 0}`

  const wholeOf = (kind: Kind): Whole => ({
    read: () => {
      const saved = rows(kind)
      return saved.length ? { found: true, value: joined(kind.shape, saved) } : missing()
    },
    write: value => together(() => writeWhole(kind, value)),
    remove: () => void together(() => rows(kind).map(r => drop(kind, r.id))),
    version: () => versionOf(kind),
  })

  const folderOf = (kind: Kind): Folder => ({
    names: guarded(() => db.all('SELECT id FROM records WHERE kind = ? ORDER BY id', kind.name).map(r => String(r.id))),
    read: name => {
      const saved = row(kind, name)
      return saved ? { found: true, value: saved.body === null ? undefined : JSON.parse(saved.body) } : missing()
    },
    write: (name, value) => put(kind, { id: name, body: value === undefined ? null : JSON.stringify(value) }, now()),
    remove: name => drop(kind, name),
    at: guarded(name => {
      const at = db.get('SELECT at FROM records WHERE kind = ? AND id = ?', kind.name, name)?.at
      return at === undefined ? undefined : Number(at)
    }),
    versions: guarded(() => new Map(db.all('SELECT id, rev FROM records WHERE kind = ? ORDER BY id', kind.name).map(r => [String(r.id), String(r.rev)]))),
  })

  const linesOf = (kind: Kind): Lines => ({
    read: () => joined(kind.shape, rows(kind)) as unknown[],
    add: (value, most) =>
      together(() => {
        const pos = last(kind) + 1
        put(kind, linePieces([value], pos)[0], now(), pos)
        const saved = rows(kind)
        let size = saved.reduce((n, r) => n + Buffer.byteLength(r.body ?? '') + 1, 0)
        if (size <= most) return
        for (const r of saved) {
          if (size < most / 2) break
          size -= Buffer.byteLength(r.body ?? '') + 1
          drop(kind, r.id)
        }
      }),
  })

  const wholes = new Map<string, Whole>()
  const folders = new Map<string, Folder>()
  const lines = new Map<string, Lines>()
  for (const [path, kind] of byPath) {
    if (isFolder(kind)) folders.set(path, folderOf(kind))
    else if (kind.shape.as === 'lines') lines.set(path, linesOf(kind))
    else wholes.set(path, wholeOf(kind))
  }

  return {
    whole: path => wholes.get(path),
    folder: path => folders.get(path),
    lines: path => lines.get(path),
    together,
    rows,
    row,
    put,
    drop,
    counts: () => new Map(db.all('SELECT kind, count(*) AS n FROM records GROUP BY kind').map(r => [String(r.kind), Number(r.n)])),
    onChange: fn => void listeners.push(fn),
  }
}

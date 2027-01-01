import { lstatSync, mkdirSync, readdirSync, rmdirSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { isRecord, num, rec, records, str, writeAtomic } from '../../../core/json.ts'
import { type Logger, errCode, errorMessage } from '../../../core/log.ts'
import { readStateFile, writeStateFile } from '../../../core/state-file.ts'
import { type Diagram, type DiagramKind, pictureId, sourceOf } from './diagrams.ts'

type KeptDiagram = { id: string; title: string; width: number; height: number; kind?: DiagramKind; source?: string; name: string; at: number }
type KeptSession = { id: string; title: string; diagrams: KeptDiagram[] }

const NAME = /^[\w-]{1,80}$/
const PICTURE = /^[^/\\\0]+\.(png|svg)$/
const MAX_REMOVED = 5000
const MAX_SLUG = 30
const INDEX = 'index.json'

const isName = (id: string): boolean => NAME.test(id)

export function pictureName(title: string, id: string, ext: string): string {
  const slug = Array.from(
    title
      .normalize('NFC')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, '-')
      .replace(/^-+/, ''),
  )
    .slice(0, MAX_SLUG)
    .join('')
    .replace(/-+$/, '')
  return `${slug ? `${slug}-` : ''}${id}${ext}`
}

export const drawnAt = (id: string, now: number): number => Number(/^(\d{13})-/.exec(id)?.[1]) || now

function keptFrom(d: Record<string, unknown>): KeptDiagram[] {
  const id = str(d.id)
  const name = str(d.name)
  if (!isName(id) || !PICTURE.test(name)) return []
  const kind = d.kind === 'mermaid' || d.kind === 'svg' ? d.kind : undefined
  return [{ id, name, title: str(d.title), width: num(d.width), height: num(d.height), at: num(d.at), ...(kind && str(d.source) ? { kind, source: str(d.source) } : {}) }]
}

type DiagramStoreWorld = { dir: string; log: Pick<Logger, 'warn' | 'info'>; now?: () => number }

export type DiagramStore = {
  add: (session: string, title: string, drawn: readonly Diagram[], read: (file: string) => Buffer) => void
  rename: (session: string, title: string) => void
  remove: (session: string, ids: readonly string[]) => void
  sessions: () => KeptSession[]
  session: (id: string) => KeptSession | undefined
  picture: (session: string, d: KeptDiagram) => string | undefined
  isRemoved: (id: string) => boolean
  version: () => number
}

export function diagramStore(w: DiagramStoreWorld): DiagramStore {
  const now = w.now ?? Date.now
  const removedFile = join(w.dir, 'removed.json')
  let loaded: { sessions: Map<string, KeptSession>; removed: Set<string> } | null = null
  let changes = 0

  const isPlainDir = (dir: string): boolean => lstatSync(dir, { throwIfNoEntry: false })?.isDirectory() ?? false

  function load() {
    if (loaded) return loaded
    const sessions = new Map<string, KeptSession>()
    let names: string[] = []
    try {
      names = readdirSync(w.dir)
    } catch (err) {
      if (errCode(err) !== 'ENOENT') throw err
    }
    for (const id of names) {
      if (!isName(id) || !isPlainDir(join(w.dir, id))) continue
      const index = readStateFile({ file: join(w.dir, id, INDEX), parse: rec, log: w.log, unreadable: 'diagram index unreadable' })
      const diagrams = records(index.diagrams).flatMap(keptFrom)
      if (diagrams.length) sessions.set(id, { id, title: str(index.title), diagrams })
    }
    const gone = readStateFile({ file: removedFile, parse: (v): unknown => v, log: w.log, unreadable: 'removed diagrams unreadable' })
    const ids = isRecord(gone) && Array.isArray(gone.ids) ? gone.ids : []
    loaded = { sessions, removed: new Set(ids.filter((x): x is string => typeof x === 'string')) }
    return loaded
  }

  function save(s: KeptSession): void {
    writeStateFile(join(w.dir, s.id, INDEX), { v: 1, title: s.title, diagrams: s.diagrams })
    load().sessions.set(s.id, s)
    changes++
  }

  function unlink(path: string): void {
    try {
      unlinkSync(path)
    } catch (err) {
      if (errCode(err) !== 'ENOENT') w.log.warn('diagram picture not removed', { path, err: errorMessage(err) })
    }
  }

  return {
    add: (session, title, drawn, read) => {
      if (!isName(session)) return
      const { sessions, removed } = load()
      const had = sessions.get(session)
      const ids = new Set(had?.diagrams.map(d => d.id))
      const fresh = drawn.filter(d => {
        const id = pictureId(d)
        return isName(id) && !ids.has(id) && !removed.has(id)
      })
      if (!fresh.length) return
      const dir = join(w.dir, session)
      mkdirSync(dir, { recursive: true })
      if (!isPlainDir(dir)) throw new Error(`${dir} is a link`)
      const added = fresh.flatMap((d): KeptDiagram[] => {
        const id = pictureId(d)
        const name = pictureName(d.title, id, d.file.endsWith('.svg') ? '.svg' : '.png')
        let picture: Buffer
        try {
          picture = read(d.file)
        } catch (err) {
          w.log.warn('diagram not kept', { id, path: d.file, err: errorMessage(err) })
          return []
        }
        writeAtomic(join(dir, name), picture)
        return [{ id, name, title: d.title, width: d.width, height: d.height, at: drawnAt(id, now()), ...sourceOf(d) }]
      })
      if (!added.length) return
      save({ id: session, title: title || had?.title || '', diagrams: [...(had?.diagrams ?? []), ...added] })
      w.log.info('diagrams kept', { claude_session: session, n: added.length })
    },
    rename: (session, title) => {
      const s = load().sessions.get(session)
      if (s && title && s.title !== title) save({ ...s, title })
    },
    remove: (session, ids) => {
      const { sessions, removed } = load()
      const going = new Set(ids)
      for (const id of going) removed.add(id)
      for (const id of removed) {
        if (removed.size <= MAX_REMOVED) break
        removed.delete(id)
      }
      writeStateFile(removedFile, { v: 1, ids: [...removed] })
      changes++
      const s = sessions.get(session)
      const dir = join(w.dir, session)
      if (!s || !isPlainDir(dir)) return
      const diagrams = s.diagrams.filter(d => !going.has(d.id))
      if (diagrams.length) save({ ...s, diagrams })
      else sessions.delete(session)
      for (const d of s.diagrams) if (going.has(d.id)) unlink(join(dir, d.name))
      if (diagrams.length) return
      unlink(join(dir, INDEX))
      try {
        rmdirSync(dir)
      } catch (err) {
        if (errCode(err) !== 'ENOTEMPTY' && errCode(err) !== 'EEXIST') w.log.warn('diagram folder not removed', { path: dir, err: errorMessage(err) })
      }
    },
    sessions: () => [...load().sessions.values()],
    session: id => load().sessions.get(id),
    picture: (session, d) => {
      const dir = join(w.dir, session)
      const path = join(dir, d.name)
      return isPlainDir(dir) && lstatSync(path, { throwIfNoEntry: false })?.isFile() ? path : undefined
    },
    isRemoved: id => load().removed.has(id),
    version: () => changes,
  }
}

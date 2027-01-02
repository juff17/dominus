import { closeSync, existsSync, fstatSync, openSync, readSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { readJsonFile, rec, str } from '../core/json.ts'
import { logger, onceLogger, warnOnce } from '../core/log.ts'
import { type Transcript, addEntry, emptyTranscript } from './transcript.ts'
import type { HookedId } from './coders/coder.ts'
import { hooked } from './coders/hooked.ts'
import { IN_BACKGROUND, linesFrom, withFile } from './lines.ts'
import type { Session } from './sessions.ts'

const log = logger('watch')

type SessionRef = Pick<Session, 'sessionId' | 'cwd' | 'coder'>

export function findTranscript(projects: string, s: SessionRef): string | null {
  if (s.coder) {
    const path = hooked(s.coder).transcriptOf(s.sessionId)
    return existsSync(path) ? path : null
  }
  const guess = join(projects, s.cwd.replace(/[^a-zA-Z0-9]/g, '-'), `${s.sessionId}.jsonl`)
  if (existsSync(guess)) return guess
  try {
    for (const dir of readdirSync(projects)) {
      const p = join(projects, dir, `${s.sessionId}.jsonl`)
      if (existsSync(p)) return p
    }
  } catch (err) {
    warnOnce(log, 'projects folder unreadable', err, { path: projects })
  }
  return null
}

type Tail = { path: string; offset: number; rest: Buffer; t: Transcript; file: string; coder?: HookedId }
type SessionTail = Tail & { subs: Map<string, Tail>; finished: Map<string, { call: string; size: number }> }

export type Subagent = { description: string; t: Transcript; pausedAt?: number }

export type TranscriptReader = {
  read(s: SessionRef): Transcript
  subagents(s: SessionRef): Subagent[]
  keep(live: Set<string>): void
  cached(): string[]
}

const newTail = (path: string): Tail => ({ path, offset: 0, rest: Buffer.alloc(0), t: emptyTranscript(), file: '' })

function tail(tr: Tail, buf: Buffer): Transcript {
  let size: number
  let file: string
  try {
    const st = statSync(tr.path)
    size = st.size
    file = `${st.dev}:${st.ino}`
  } catch (err) {
    warnOnce(log, 'transcript unreadable', err, { path: tr.path })
    return tr.t
  }
  if (size < tr.offset || (tr.file && file !== tr.file)) Object.assign(tr, { offset: 0, rest: Buffer.alloc(0), t: emptyTranscript() })
  tr.file = file
  if (size === tr.offset) return tr.t
  let fd: number
  try {
    fd = openSync(tr.path, 'r')
  } catch (err) {
    warnOnce(log, 'transcript unreadable', err, { path: tr.path })
    return tr.t
  }
  try {
    while (tr.offset < size) {
      const n = readSync(fd, buf, 0, Math.min(buf.length, size - tr.offset), tr.offset)
      if (n <= 0) break
      tr.offset += n
      const data = Buffer.concat([tr.rest, buf.subarray(0, n)])
      const end = data.lastIndexOf(10)
      tr.rest = Buffer.from(end < 0 ? data : data.subarray(end + 1))
      if (end >= 0) readLines(tr.t, data.subarray(0, end).toString('utf8'), tr.path, tr.coder)
    }
  } catch (err) {
    warnOnce(log, 'transcript unreadable', err, { path: tr.path })
  } finally {
    closeSync(fd)
  }
  return tr.t
}

const sizeOf = (path: string): number => statSync(path, { throwIfNoEntry: false })?.size ?? 0

function readSubagents(tr: SessionTail, buf: Buffer): Subagent[] {
  const dir = join(tr.path.replace(/\.jsonl$/, ''), 'subagents')
  let files: string[] = []
  try {
    files = readdirSync(dir).filter(f => f.endsWith('.jsonl'))
  } catch (err) {
    warnOnce(log, 'subagents folder unreadable', err, { path: dir })
    return []
  }
  const out: Subagent[] = []
  for (const f of files) {
    const path = join(dir, f)
    const was = tr.finished.get(f)
    if (was && tr.t.paused[was.call] === undefined && was.size === sizeOf(path)) continue
    const meta = rec(readJsonFile(path.replace(/\.jsonl$/, '.meta.json'), onceLogger(log), 'subagent meta unreadable'))
    const call = str(meta.toolUseId)
    const pausedAt = tr.t.paused[call]
    if (meta.finished && pausedAt === undefined) {
      tr.subs.delete(f)
      tr.finished.set(f, { call, size: sizeOf(path) })
      continue
    }
    tr.finished.delete(f)
    let sub = tr.subs.get(f)
    if (!sub) {
      sub = newTail(path)
      tr.subs.set(f, sub)
    }
    out.push({ description: str(meta.description), t: tail(sub, buf), pausedAt })
  }
  return out
}

const MISS_MS = 5000

export function transcriptReader(projects: string, chunk = 1 << 20, now: () => number = Date.now): TranscriptReader {
  const transcripts = new Map<string, SessionTail>()
  const missed = new Map<string, number>()
  const buf = Buffer.alloc(chunk)
  const find = (s: SessionRef): string | null => {
    if (Math.abs(now() - (missed.get(s.sessionId) ?? Number.NEGATIVE_INFINITY)) < MISS_MS) return null
    const path = findTranscript(projects, s)
    if (path) missed.delete(s.sessionId)
    else missed.set(s.sessionId, now())
    return path
  }
  return {
    read(s) {
      let tr = transcripts.get(s.sessionId)
      if (!tr) {
        const path = find(s)
        if (!path) return emptyTranscript()
        tr = { ...newTail(path), coder: s.coder, subs: new Map(), finished: new Map() }
        transcripts.set(s.sessionId, tr)
      } else if (!existsSync(tr.path)) {
        const path = find(s)
        if (path && path !== tr.path) {
          log.info('transcript moved', { id: s.sessionId, from: tr.path, to: path })
          tr.path = path
          tr.subs.clear()
        }
      }
      return tail(tr, buf)
    },
    subagents(s) {
      const tr = transcripts.get(s.sessionId)
      return tr && !tr.coder ? readSubagents(tr, buf) : []
    },
    keep(live) {
      for (const id of transcripts.keys()) if (!live.has(id)) transcripts.delete(id)
      for (const id of missed.keys()) if (!live.has(id)) missed.delete(id)
    },
    cached: () => [...transcripts.keys()],
  }
}

const WANTED = ['"type":"assistant"', '"type":"user"', '"queue-operation"', '-title"', '"type":"agent-name"', '"subtype":"compact_boundary"', '"subtype":"away_summary"', '"subtype":"turn_duration"']

const isWanted = (line: string): boolean => !line.startsWith('{"type":"api-request') && WANTED.some(w => line.includes(w))

export const entriesOf = (line: string, coder?: HookedId): unknown[] => (coder ? hooked(coder).entriesOf(line) : [JSON.parse(line)])

export function readLines(t: Transcript, text: string, path = '', coder?: HookedId): void {
  for (const line of text.split('\n')) {
    if (coder ? !line : !isWanted(line)) continue
    try {
      for (const entry of entriesOf(line, coder)) addEntry(t, entry)
    } catch (err) {
      warnOnce(log, 'transcript line skipped', err, { path })
    }
  }
}

export async function readWhole(projects: string, s: SessionRef): Promise<Transcript> {
  const t = emptyTranscript()
  const path = findTranscript(projects, s)
  if (!path) return t
  await withFile(path, async file => {
    for await (const { lines } of linesFrom(file, 0, fstatSync(file).size, IN_BACKGROUND)) for (const { text } of lines) readLines(t, text, path, s.coder)
  })
  return t
}

import { closeSync, fstatSync, openSync, readSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { isRecord, readJsonFile, str } from '../core/json.ts'
import { logger, onceLogger, warnOnce } from '../core/log.ts'
import { isJustNow } from '../core/steady.ts'
import { t } from '../core/text.ts'
import { type Agent, AgentKind, AgentState, namedBy, repoOf, titleOf } from './classify.ts'
import type { HookedId } from './coders/coder.ts'
import { type AgentRole, roleOf } from './roles.ts'
import { findTranscript, readLines } from './tail.ts'
import { promptLine, promptTitle } from './text.ts'
import { type Names, emptyTranscript } from './transcript.ts'

const log = logger('watch')
const CHUNK_BYTES = 256 * 1024
const TAIL_BYTES = 128 * 1024
const FAILED_KEEP_MS = 3 * 24 * 3600_000
const STARTING_MS = 30_000
const FINISHED = new Set(['done', 'stopped'])

export type Job = { id: string; sessionId: string; name: string; nameSource: string; cwd: string; branch: string; startedAt: number; live: boolean; state: string; endedAt?: number; coder?: HookedId }

export const isFinished = (j: Pick<Job, 'state'>): boolean => FINISHED.has(j.state)

export function allJobs(json: unknown): Job[] | null {
  if (!Array.isArray(json)) return null
  return json.flatMap((v): Job[] => {
    if (!isRecord(v) || v.kind !== 'background') return []
    const { id, sessionId } = v
    if (typeof id !== 'string' || !id || typeof sessionId !== 'string' || !sessionId) return []
    const state = typeof v.state === 'string' ? v.state : ''
    return [
      {
        id,
        sessionId,
        name: typeof v.name === 'string' ? v.name : '',
        nameSource: typeof v.nameSource === 'string' ? v.nameSource : '',
        cwd: typeof v.cwd === 'string' ? v.cwd : '',
        branch: '',
        startedAt: typeof v.startedAt === 'number' ? v.startedAt : 0,
        live: typeof v.pid === 'number' && v.pid > 0,
        state,
      },
    ]
  })
}

type Place = { at: number; cwd: string; branch: string }

function modifiedAt(file: string): number {
  try {
    return statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0
  } catch (err) {
    warnOnce(log, 'job file unreadable', err, { path: file })
    return 0
  }
}

export function jobPlacer(claudeDir: string): (jobs: readonly Job[]) => Job[] {
  const places = new Map<string, Place>()
  const placeOf = (id: string): Place => {
    const file = join(claudeDir, 'jobs', id, 'state.json')
    const at = modifiedAt(file)
    const had = places.get(id)
    if (had && had.at === at) return had
    const v = at ? readJsonFile(file, onceLogger(log), 'job file unreadable') : undefined
    const place = { at, cwd: isRecord(v) ? str(v.worktreePath) : '', branch: isRecord(v) ? str(v.worktreeBranch) : '' }
    places.set(id, place)
    return place
  }
  return jobs => {
    const ids = new Set(jobs.map(j => j.id))
    for (const id of places.keys()) if (!ids.has(id)) places.delete(id)
    return jobs.map(j => {
      const p = placeOf(j.id)
      return p.cwd ? { ...j, cwd: p.cwd, branch: p.branch } : j
    })
  }
}

export const stoppedJobs = (jobs: readonly Job[], live: ReadonlySet<string>, now: number): Job[] =>
  jobs.filter(j => !j.live && !live.has(j.sessionId) && !isJustNow(j.startedAt, STARTING_MS, now))

export const shown = (j: Job, since: number, now: number): boolean => j.state !== 'failed' || now - Math.max(since, j.endedAt ?? 0) < FAILED_KEEP_MS

export type Head = { prompt: string; said: string; names: Names; branch: string }

const NAME_LINE = /"type":"(?:ai-title|custom-title|agent-name)"/
const AI_LINE = '"type":"ai-title"'

function readSpan(fd: number, from: number, to: number): Buffer {
  const buf = Buffer.alloc(to - from)
  let n = 0
  while (n < buf.length) {
    const got = readSync(fd, buf, n, buf.length - n, from + n)
    if (got <= 0) break
    n += got
  }
  return buf.subarray(0, n)
}

function lastNames(fd: number, from: number, size: number): string[] {
  const start = Math.max(from, size - TAIL_BYTES)
  const lines = readSpan(fd, start, size).toString('utf8').split('\n')
  if (start === from) return lines.filter(l => NAME_LINE.test(l))
  const names = lines.slice(1).filter(l => NAME_LINE.test(l))
  const firstAi = names.findIndex(l => l.includes(AI_LINE))
  return names.filter((l, i) => i >= firstAi || l.includes('"type":"custom-title"'))
}

export function readHead(path: string, coder?: HookedId): Head {
  const fd = openSync(path, 'r')
  try {
    const { size } = fstatSync(fd)
    const tr = emptyTranscript()
    const isFound = (): boolean => Boolean(tr.startPrompt && (tr.names.custom || tr.names.agent || tr.names.ai))
    let at = 0
    let rest: Buffer = Buffer.alloc(0)
    while (at < size && !isFound()) {
      const chunk = readSpan(fd, at, Math.min(size, at + CHUNK_BYTES))
      if (!chunk.length) break
      at += chunk.length
      const data = Buffer.concat([rest, chunk])
      const end = at >= size ? data.length : data.lastIndexOf(10) + 1
      rest = data.subarray(end)
      for (const line of data.subarray(0, end).toString('utf8').split('\n')) {
        if (!isFound() || NAME_LINE.test(line)) readLines(tr, line, path, coder)
      }
    }
    for (const line of lastNames(fd, at - rest.length, size)) readLines(tr, line, path, coder)
    const said = tr.startPrompt?.text ?? ''
    return { prompt: promptLine(said), said, names: tr.names, branch: tr.branch }
  } finally {
    closeSync(fd)
  }
}

function fromTranscript(path: string | null, coder?: HookedId): { head: Head | null; at: number } {
  if (!path) return { head: null, at: 0 }
  const at = statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? 0
  try {
    return { head: readHead(path, coder), at }
  } catch (err) {
    warnOnce(log, 'transcript head unreadable', err, { path })
    return { head: null, at }
  }
}

export function headOf(path: string | null, coder?: HookedId): { head: Head | null; at: number } {
  return fromTranscript(path, coder)
}

export function jobTitle(j: Pick<Job, 'name' | 'nameSource'>, head: Head | null, repo: string): string {
  const named = j.nameSource ? namedBy(j.nameSource) : !head?.names.ai
  const given = head && named && !head.said.trim().startsWith(j.name.trim()) ? j.name : ''
  const listed = j.nameSource && namedBy(j.nameSource) ? j.name : promptTitle(j.name)
  return head ? titleOf(head.names, head.prompt, given) : listed || repo
}

export function stoppedAgent(projects: string, j: Job, recorded: AgentRole | null = null): Agent {
  const { repo, worktree } = repoOf(j.cwd)
  const { head, at } = fromTranscript(findTranscript(projects, j), j.coder)
  const prompt = head?.prompt ?? ''
  const since = at || j.startedAt
  const role = roleOf(recorded, head?.said)
  return {
    id: j.sessionId,
    pid: 0,
    kind: AgentKind.Bg,
    title: jobTitle(j, head, repo),
    repo,
    worktree,
    cwd: j.cwd,
    branch: j.branch,
    state: AgentState.Idle,
    need: null,
    via: '',
    cmd: t('agents.cmd.stopped'),
    since,
    stateSince: since,
    prompt,
    ctx: 0,
    model: '',
    jobId: j.id,
    pane: null,
    monitor: false,
    monitors: [],
    ...(role ? { role } : {}),
    ...(j.coder ? { coder: j.coder } : {}),
    stopped: true,
    ...(j.state === 'failed' ? { failed: true } : {}),
  }
}

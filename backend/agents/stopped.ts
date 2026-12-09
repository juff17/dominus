import { closeSync, openSync, readSync, statSync } from 'node:fs'
import { isRecord } from '../core/json.ts'
import { logger, warnOnce } from '../core/log.ts'
import { t } from '../core/text.ts'
import { type Agent, namedBy, repoOf, titleOf } from './classify.ts'
import { findTranscript } from './tail.ts'
import { promptLine, short } from './text.ts'
import { type Names, addEntry, emptyTranscript } from './transcript.ts'

const log = logger('watch')
const HEAD_BYTES = 256 * 1024
export const FAILED_KEEP_MS = 3 * 24 * 3600_000
export const STARTING_MS = 30_000
const FINISHED = new Set(['done', 'stopped'])

export type Job = { id: string; sessionId: string; name: string; nameSource: string; cwd: string; startedAt: number; live: boolean; state: string }

export function parseJobs(json: unknown): Job[] | null {
  if (!Array.isArray(json)) return null
  return json.flatMap((v): Job[] => {
    if (!isRecord(v) || v.kind !== 'background') return []
    const { id, sessionId } = v
    if (typeof id !== 'string' || !id || typeof sessionId !== 'string' || !sessionId) return []
    const state = typeof v.state === 'string' ? v.state : ''
    if (FINISHED.has(state)) return []
    return [
      {
        id,
        sessionId,
        name: typeof v.name === 'string' ? v.name : '',
        nameSource: typeof v.nameSource === 'string' ? v.nameSource : '',
        cwd: typeof v.cwd === 'string' ? v.cwd : '',
        startedAt: typeof v.startedAt === 'number' ? v.startedAt : 0,
        live: typeof v.pid === 'number' && v.pid > 0,
        state,
      },
    ]
  })
}

export const stoppedJobs = (jobs: readonly Job[], live: ReadonlySet<string>, now: number): Job[] =>
  jobs.filter(j => !j.live && !live.has(j.sessionId) && now - j.startedAt >= STARTING_MS)

export const shown = (j: Job, since: number, now: number): boolean => j.state !== 'failed' || now - since < FAILED_KEEP_MS

type Head = { prompt: string; said: string; names: Names }

function readHead(path: string): Head {
  const fd = openSync(path, 'r')
  try {
    const head = Buffer.alloc(HEAD_BYTES)
    const n = readSync(fd, head, 0, HEAD_BYTES, 0)
    const lines = head.subarray(0, n).toString('utf8').split('\n')
    if (n === HEAD_BYTES) lines.pop()
    const tr = emptyTranscript()
    for (const line of lines) {
      const { custom, agent, ai } = tr.names
      if (tr.prompt && (custom || agent || ai)) break
      if (line.trim()) addEntry(tr, JSON.parse(line))
    }
    const said = tr.startPrompt?.text ?? ''
    return { prompt: promptLine(said), said, names: tr.names }
  } finally {
    closeSync(fd)
  }
}

function fromTranscript(path: string | null): { head: Head | null; at: number } {
  if (!path) return { head: null, at: 0 }
  const at = statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? 0
  try {
    return { head: readHead(path), at }
  } catch (err) {
    warnOnce(log, 'transcript head unreadable', err, { path })
    return { head: null, at }
  }
}

export function stoppedAgent(projects: string, j: Job): Agent {
  const { repo, worktree } = repoOf(j.cwd)
  const { head, at } = fromTranscript(findTranscript(projects, { sessionId: j.sessionId, cwd: j.cwd }))
  const prompt = head?.prompt ?? ''
  const since = at || j.startedAt
  const named = j.nameSource ? namedBy(j.nameSource) : j.name !== head?.names.auto
  const given = head && named && !head.said.trim().startsWith(j.name.trim()) ? j.name : ''
  const listed = j.nameSource && namedBy(j.nameSource) ? j.name : short(promptLine(j.name), 60)
  return {
    id: j.sessionId,
    pid: 0,
    kind: 'bg',
    title: head ? titleOf(head.names, prompt, given) : listed || repo,
    repo,
    worktree,
    cwd: j.cwd,
    branch: '',
    state: 'idle',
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
    stopped: true,
    ...(j.state === 'failed' ? { failed: true } : {}),
  }
}

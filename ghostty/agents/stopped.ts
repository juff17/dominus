// Background agents with no process: Claude Code still lists them
// (`claude agents --json --all`), but they have no session file the watch
// could read, as after a reboot or when the background service went away.
// They show in Idle, marked stopped, until they're restarted or stopped for
// good.
//
// One that died mid-turn, as every working agent does in a reboot, Claude
// Code marks failed, and only --all lists a failed job. It can be restarted
// like the rest, but `claude stop` can't settle it, so it shows only for
// FAILED_KEEP_MS after its last write rather than forever, and closing it
// removes it with `claude rm` instead.

import { closeSync, openSync, readSync, statSync } from 'node:fs'
import { isRecord } from '../core/json.ts'
import { logger, warnOnce } from '../core/log.ts'
import { t } from '../core/text.ts'
import { type Agent, namedBy, repoOf, titleOf } from './classify.ts'
import { findTranscript } from './tail.ts'
import { promptLine, short } from './text.ts'
import { type Names, addEntry, emptyTranscript } from './transcript.ts'

const log = logger('watch')
// Enough of a transcript's start to hold the prompt it began with.
const HEAD_BYTES = 256 * 1024
export const FAILED_KEEP_MS = 3 * 24 * 3600_000
// A job just started is listed before its process is up and its session
// file is read: for this long it's starting, not stopped. Shown stopped it
// would open in the desktop's Session under its whole prompt as its title,
// and Restart stopped agents would start it a second time.
export const STARTING_MS = 30_000
// What --all adds that's over: a job that finished, or that you stopped.
const FINISHED = new Set(['done', 'stopped'])

// One background session as `claude agents --json` lists it.
// nameSource as the session file has it, '' when the listing leaves it out.
// state is Claude Code's (blocked, failed …), '' when left out.
export type Job = { id: string; sessionId: string; name: string; nameSource: string; cwd: string; startedAt: number; live: boolean; state: string }

// What isn't a background job, lacks an id or has finished is left out.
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

// A session that the watch reads live is never also stopped, even when the
// listing was taken before its process came up, and nor is one still
// starting (STARTING_MS).
export const stoppedJobs = (jobs: readonly Job[], live: ReadonlySet<string>, now: number): Job[] =>
  jobs.filter(j => !j.live && !live.has(j.sessionId) && now - j.startedAt >= STARTING_MS)

// `since` is the stopped agent's: its transcript's last write.
export const shown = (j: Job, since: number, now: number): boolean => j.state !== 'failed' || now - since < FAILED_KEEP_MS

// What the transcript's start says: the first prompt you typed and the
// names the session was given, from whole lines. A session started as a
// monitor (/pr-babysit …) is known by its prompt, which keeps it out of Idle
// as a live one is (board.ts lanes). Claude Code's own title comes after the
// first reply, so the head is read on past the prompt for it, unless a name
// that comes first (--name, /rename) already outranks it (titleOf). `said`
// is that first prompt whole.
type Head = { prompt: string; said: string; names: Names }

function readHead(path: string): Head {
  const fd = openSync(path, 'r')
  try {
    const head = Buffer.alloc(HEAD_BYTES)
    const n = readSync(fd, head, 0, HEAD_BYTES, 0)
    const lines = head.subarray(0, n).toString('utf8').split('\n')
    // A read that filled the buffer may have cut its last line.
    if (n === HEAD_BYTES) lines.pop()
    const tr = emptyTranscript()
    for (const line of lines) {
      const { custom, agent, ai } = tr.names
      if (tr.prompt && (custom || agent || ai)) break
      if (line.trim()) addEntry(tr, JSON.parse(line))
    }
    // The head is read past the first prompt, so the latest may be a later one.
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
  // When it last did anything: its transcript's last write, else its start.
  const since = at || j.startedAt
  // Named as a live one is (classify.ts nameOf). The listing's name counts
  // only when something gave it: Claude Code lists a session started with
  // no --name by its whole prompt, and later by a slug of it (nameSource
  // auto, Names.auto when the head reaches it).
  const named = j.nameSource ? namedBy(j.nameSource) : j.name !== head?.names.auto
  const given = head && named && !head.said.trim().startsWith(j.name.trim()) ? j.name : ''
  // With no transcript to read, a name nothing gave is the whole prompt:
  // its first line, as a live agent's title is.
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

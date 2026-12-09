// Proposals as files: dominusd writes them for the agents' proposals
// (services/proposals/) and settles them, and every part reads them here (the watch too, to drop the ones whose
// session ended: orphans.ts). The rows and buttons made of them are the
// tray's (services/inbox/approvals.ts).

import { spawn } from 'node:child_process'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

import { readJsonFile } from '../core/json.ts'
import { errCode, logger, onceLogger, warnOnce } from '../core/log.ts'
import { file } from '../core/contract.ts'
import { alivePid } from '../core/procfs.ts'
import type { RunResult, Runner } from '../core/proc.ts'

// Logged as the tray's, whichever program runs it, as it always was.
const log = logger('tray')

// Written by dominusd, one JSON file each, named for its id. A failed one stays
// until it's tried again, proposed again or dismissed, or until its session
// has ended (orphans.ts).
export const APPROVALS = file('approvals')

// Which fields a proposal has depends on its kind; id, kind and status are
// all readProposals checks. `handed` is approved and handed back to its
// session to do (a babysitter moves or drops its commits): its file stays
// until the session takes it, and until then every client shows it as
// waiting on that session, never as something to approve.
export type ProposalStatus = 'pending' | 'failed' | 'handed'
// `number` is the PR's, or a Jira ticket's key where a tester's comment goes.
// `isPipeline`: a pipeline or Actions run outside a PR, `number` its id.
export type ProposalPr = { url?: string; project?: string; forge?: string; repo?: string; ref?: string; number?: string | number; isPipeline?: boolean }
// GitHub's job ids are numbers in some places and strings in others, and a
// deployment's is `run:<run id>`.
export type ProposalJob = { id?: string | number; run_id?: string | number; name?: string; stage?: string; reason?: string; url?: string }
export type ProposalThread = { url?: string; where?: string; id?: string | number; author?: string; body?: string }
export type ProposalCommit = { sha: string; subject?: string; note?: string; added?: number; removed?: number }
export type ProposalCheck = { ok: boolean; name: string }
export type Proposal = {
  id: string
  kind: string
  status: ProposalStatus
  at?: number
  title?: string
  // The title's parts (services/proposals/headline.ts): what it's about,
  // what it does and the rest. Not on a proposal from before them.
  subject?: string
  action?: string
  detail?: string
  // Written by a Python skill before stage 7 of the Dominus MCP spec: such a
  // file is read, and settled by dominusd when it knows its kind.
  script?: string
  claude_session?: string
  pane?: string
  // The writer's $TMUX, which says which tmux server `pane` is on.
  tmux?: string
  pr?: ProposalPr
  // A reply's. `briefing` says why it needs the user's call.
  thread?: ProposalThread
  // A reply's or a review comment's text, as it will be posted.
  body?: string
  // A review comment's place in the PR's diff, at the head it was read on.
  comment?: { path: string; line: number; side?: string; sha?: string }
  // A review comment's reason, for the user alone: never posted.
  context?: string
  // A tester's Jira comment's screenshots, in order.
  images?: string[]
  briefing?: string
  // A notice's: what kind of fix (released code, or a setting), the log
  // line that shows the cause, and the fix the agent suggests.
  category?: string
  cause?: string
  fix?: string
  commit?: ProposalCommit
  // A push's. `removes` are the commits it takes off the remote.
  commits?: ProposalCommit[]
  removes?: ProposalCommit[]
  local?: string
  remote?: string
  branch?: string
  worktree?: string
  lease?: string
  head?: string
  remote_head?: string
  checks?: ProposalCheck[]
  command?: string
  // An open's (a push too, and a PR or MR for it): the branch it opens
  // into, where its diff starts, and the PR's title.
  base?: string
  from?: string
  pr_title?: string
  // A move's: the commit it rebases onto.
  onto?: string
  // For retry, manual and deploy.
  job?: ProposalJob
  // What the last try said, on a failed one.
  result?: { message?: string; at?: number }
}

// The kinds whose text you can edit before it's posted: a babysit's reply, a
// reviewer's comments, a tester's Jira comment and a ticket's PR body.
export const EDITABLE: ReadonlySet<string> = new Set(['reply', 'comment', 'general', 'jira', 'open'])
export const editable = (p: Pick<Proposal, 'kind'>): boolean => EDITABLE.has(p.kind)

const isProposal = (v: unknown): v is Proposal =>
  typeof v === 'object' &&
  v !== null &&
  'id' in v &&
  typeof v.id === 'string' &&
  'kind' in v &&
  typeof v.kind === 'string' &&
  'status' in v &&
  (v.status === 'pending' || v.status === 'failed' || v.status === 'handed')

// What waits on you: everything but a hand-back.
export const waitsOnYou = (p: Pick<Proposal, 'status'>): boolean => p.status !== 'handed'

// The proposals that wait on you, pending or failed: what can be approved,
// rejected or tried again.
export const readApprovals = (dir = APPROVALS): Proposal[] => readProposals(dir).filter(waitsOnYou)

// One proposal's file by its id, whatever its status (a settled one too),
// with the list's shape checks; null when there's none of that id.
export function readProposalFile(id: string, dir = APPROVALS): Proposal | null {
  if (!/^[\w.-]+$/.test(id)) return null
  let p: unknown
  try {
    p = JSON.parse(readFileSync(join(dir, `${id}.json`), 'utf8'))
  } catch {
    return null
  }
  return isRecordValue(p) && p.id === id && typeof p.kind === 'string' && typeof p.status === 'string' ? textFields(p as Proposal) : null
}

// Every proposal still on file, hand-backs included.
export function readProposals(dir = APPROVALS): Proposal[] {
  let files: string[] = []
  try {
    files = readdirSync(dir).filter(f => f.endsWith('.json'))
  } catch (err) {
    warnOnce(log, 'approvals folder unreadable', err, { path: dir })
    return []
  }
  const out: Proposal[] = []
  for (const f of files.sort()) {
    // One gone since the listing was answered meanwhile: no news.
    const p = readJsonFile(join(dir, f), onceLogger(log), 'approval skipped')
    if (!isProposal(p)) continue
    // Each file is named for its id: one that isn't
    // would have a dismiss or a sweep remove another proposal's file.
    if (f !== `${p.id}.json`) {
      warnOnce(log, 'approval skipped', new Error('file not named for its id'), { path: join(dir, f), id: p.id })
      continue
    }
    out.push(textFields(p))
  }
  return out
}

// The fields read as text everywhere (a pane, $TMUX, a session id) dropped
// when they aren't: one file with "tmux": 1 would otherwise throw in every
// snapshot dominusd builds, and take it down with it.
const TEXT_FIELDS = ['title', 'subject', 'action', 'detail', 'script', 'claude_session', 'pane', 'tmux', 'body', 'briefing', 'context', 'local', 'remote', 'branch', 'worktree', 'lease', 'head', 'remote_head', 'command', 'onto'] as const
// Lists of records (a push's commits, a reply's checks), records (the PR, a
// thread, a job) and lists of text (screenshots): one of another shape is
// dropped, as is a list's item that isn't a record.
const RECORD_LISTS = ['commits', 'removes', 'checks'] as const
const RECORDS = ['pr', 'thread', 'job', 'comment', 'result', 'commit'] as const
const isRecordValue = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
function textFields(p: Proposal): Proposal {
  const out: Record<string, unknown> = { ...p }
  for (const k of TEXT_FIELDS) if (k in out && typeof out[k] !== 'string') delete out[k]
  if ('at' in out && typeof out.at !== 'number') delete out.at
  for (const k of RECORD_LISTS) if (k in out) out[k] = Array.isArray(out[k]) ? (out[k] as unknown[]).filter(isRecordValue) : []
  for (const k of RECORDS) if (k in out && !isRecordValue(out[k])) delete out[k]
  if ('images' in out) out.images = Array.isArray(out.images) ? out.images.filter((i): i is string => typeof i === 'string') : []
  for (const [record, keys] of [['pr', ['url', 'repo', 'ref', 'project', 'forge', 'key']], ['thread', ['url', 'body', 'where', 'author']]] as const) {
    const r = out[record]
    if (isRecordValue(r)) out[record] = Object.fromEntries(Object.entries(r).filter(([k, v]) => !(keys as readonly string[]).includes(k) || typeof v === 'string'))
  }
  return out as Proposal
}

// An approval's whole time limit, longer than its slowest step (a git push
// it gives two minutes), so only a hung one is cut off.
export const APPROVAL_MS = 180_000
const KILL_AFTER_MS = 5000

// Like core's run(), but in a process group of its own that a timeout stops
// whole. An approval does its work in git and gh children; stopping only
// the first would leave a push or a POST to land after the tray said it was
// stopped, with the proposal still pending, so a retry would do it twice.
export const runGroup: Runner = (args, opts = {}) =>
  new Promise(resolve => {
    const child = spawn(args[0] ?? '', args.slice(1), { detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    let err = ''
    child.stdout.setEncoding('utf8').on('data', (d: string) => (out += d))
    child.stderr.setEncoding('utf8').on('data', (d: string) => (err += d))
    const stop = (signal: NodeJS.Signals) => {
      try {
        if (child.pid) process.kill(-child.pid, signal)
      } catch (e) {
        // ESRCH: the group was gone already.
        if (errCode(e) !== 'ESRCH') log.warn('approval not stopped', { cmd: args, signal, err: e })
      }
    }
    const timers: NodeJS.Timeout[] = []
    let timedOut = false
    const timeUp = () => {
      timedOut = true
      stop('SIGTERM')
      timers.push(setTimeout(() => stop('SIGKILL'), KILL_AFTER_MS))
    }
    if (opts.timeout) timers.push(setTimeout(timeUp, opts.timeout))
    const done = (r: RunResult) => {
      for (const timer of timers) clearTimeout(timer)
      resolve(r)
    }
    child.on('error', e => done({ ok: false, out, err: (err || e.message).trim(), exit: null }))
    child.on('close', code => done({ ok: code === 0, out, err: err.trim(), exit: code, ...(timedOut ? { code: 'ETIMEDOUT' } : {}) }))
  })

export type ApprovalResult = { ok: boolean; message: string }

// An approval under way, by the marker dominusd writes as it starts and
// clears as it ends: one whose process is gone was killed part way, and is
// no longer running (approving it again fails it, as cut off).
export function runningNow(running: unknown): boolean {
  if (!running) return false
  const pid = (running as { pid?: unknown }).pid
  return typeof pid !== 'number' || alivePid(pid)
}

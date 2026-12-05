// Proposals as files: each skill's approval.py (pr-babysit's, review's,
// test's) writes them and runs them, and every part reads them here (the watch too, to drop the ones whose
// session ended: orphans.ts). The rows and buttons made of them are the
// tray's (services/inbox/approvals.ts).

import { spawn } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { readJsonFile } from '../core/json.ts'
import { errCode, logger, onceLogger, warnOnce } from '../core/log.ts'
import { file } from '../core/contract.ts'
import { alivePid } from '../core/procfs.ts'
import { CLAUDE_DIR, CONF } from '../core/paths.ts'
import type { RunResult, Runner } from '../core/proc.ts'
import { t } from '../core/text.ts'

// Logged as the tray's, whichever program runs it, as it always was.
const log = logger('tray')

// Written by a skill's approval.py, one JSON file each, naming that script. A failed one stays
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
export type ProposalPr = { url?: string; project?: string; forge?: string; repo?: string; ref?: string; number?: string | number }
// GitHub's job ids are numbers in some places and strings in others, and a
// deployment's is `run:<run id>`.
export type ProposalJob = { id?: string | number; run_id?: string | number; name?: string; stage?: string; reason?: string }
export type ProposalThread = { url?: string; where?: string; id?: string | number; author?: string; body?: string }
export type ProposalCommit = { sha: string; subject?: string; note?: string; added?: number; removed?: number }
export type ProposalCheck = { ok: boolean; name: string }
export type Proposal = {
  id: string
  kind: string
  status: ProposalStatus
  at?: number
  title?: string
  // The approval.py that wrote it, which is the one that settles it.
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
  // A tester's Jira comment's screenshots, in order.
  images?: string[]
  briefing?: string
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
  // A move's: the commit it rebases onto.
  onto?: string
  // For retry, manual and deploy.
  job?: ProposalJob
  // What the last try said, on a failed one.
  result?: { message?: string; at?: number }
}

// The kinds whose text you can edit before it's posted: a babysit's reply and
// a reviewer's comment and a tester's Jira comment.
export const EDITABLE: ReadonlySet<string> = new Set(['reply', 'comment', 'jira'])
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
    // approval.py names each file for its id (path_of): one that isn't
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
const TEXT_FIELDS = ['title', 'script', 'claude_session', 'pane', 'tmux', 'body', 'briefing', 'local', 'remote', 'branch', 'worktree', 'lease', 'head', 'remote_head', 'command', 'onto'] as const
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

// Longer than approval.py's own slowest step (a git push it gives two
// minutes), so only a hung one is cut off.
export const APPROVAL_MS = 180_000
const KILL_AFTER_MS = 5000

// Like core's run(), but in a process group of its own that a timeout stops
// whole. approval.py does its work in git and gh children; stopping only
// python would leave a push or a POST to land after the tray said it was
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
    const timeUp = () => {
      stop('SIGTERM')
      timers.push(setTimeout(() => stop('SIGKILL'), KILL_AFTER_MS))
    }
    if (opts.timeout) timers.push(setTimeout(timeUp, opts.timeout))
    const done = (r: RunResult) => {
      for (const timer of timers) clearTimeout(timer)
      resolve(r)
    }
    child.on('error', e => done({ ok: false, out, err: (err || e.message).trim(), exit: null }))
    child.on('close', code => done({ ok: code === 0, out, err: err.trim(), exit: code }))
  })

export type ApprovalResult = { ok: boolean; message: string }

// approval.py's answer: JSON on stdout's last line, or, for a refusal it
// raises (SystemExit), on stderr, as JSON or as plain text. A traceback
// gives its last line.
const lastLine = (text: string): string => (text.trim().split('\n').pop() ?? '').trim()
function answerIn(text: string): ApprovalResult | null {
  let out: unknown
  try {
    out = JSON.parse(lastLine(text))
  } catch {
    // Not JSON: the caller shows the line as text instead.
    return null
  }
  if (typeof out !== 'object' || out === null || Array.isArray(out)) return null
  const answer: { ok?: unknown; message?: unknown } = out
  return { ok: Boolean(answer.ok), message: String(answer.message ?? '') }
}

const failure = (r: RunResult, timedOut: boolean): string =>
  timedOut ? t('tray.approval.scriptSlow') : lastLine(r.err) || lastLine(r.out) || t('tray.approval.scriptFailed')

export type ApprovalScript = Partial<Pick<Proposal, 'id' | 'kind' | 'script'>>

// Where an approval.py may be run from: a skill of the hub plugin, as
// Claude Code installed it (plugins/cache/<marketplace>/dominus/<version>),
// or as this repo holds it. A proposal file names its script, and the folder
// it's in is one an agent can write, so one naming its own approval.py
// elsewhere (another plugin's folder included) is never run. Not a worktree's:
// a sandboxed agent may write those (sandbox.ts keeps it off the checkout's
// own hub-plugin), and approving would run what it wrote outside the
// sandbox. Judged by where a link points.
const SCRIPT_UNDER: readonly RegExp[] = [/^plugins\/cache\/[^/]+\/dominus\/[^/]+\/skills\/[^/]+\/scripts\/approval\.py$/, /^hub-plugin\/skills\/[^/]+\/scripts\/approval\.py$/]
export function trustedRoots(claudeDir = CLAUDE_DIR, repo = dirname(CONF)): string[] {
  return [claudeDir, repo].map(r => (existsSync(r) ? realpathSync(r) : r))
}
// The script's real path when it's one the hub may run, else null: the path
// run is that one, not the one the proposal wrote, so a link swapped between
// the check and the run can't point it at another file.
export function trustedPath(script: string, roots: readonly string[] = trustedRoots()): string | null {
  if (!existsSync(script)) return null
  const real = realpathSync(script)
  return roots.some(r => real.startsWith(`${r}/`) && SCRIPT_UNDER.some(re => re.test(real.slice(r.length + 1)))) ? real : null
}
export const trustedScript = (script: string, roots: readonly string[] = trustedRoots()): boolean => trustedPath(script, roots) !== null

// An approval under way, by the marker approval.py writes as it starts and
// clears as it ends: one whose process is gone was killed part way, and is
// no longer running (approving it again fails it, as cut off).
export function runningNow(running: unknown): boolean {
  if (!running) return false
  const pid = (running as { pid?: unknown }).pid
  return typeof pid !== 'number' || alivePid(pid)
}

// Runs the approval.py that wrote the proposal, so a babysit from a
// worktree's skill is approved by the same code. Under zsh, so what ~/.zshenv
// sets (PATH, or a token exported in place of a gh/glab login) reaches it: the
// panel that runs this didn't load it.
export async function runApproval(p: ApprovalScript | null | undefined, args: string[], exec: Runner = runGroup, timeout = APPROVAL_MS, trusted: (script: string) => string | null = trustedPath): Promise<ApprovalResult> {
  if (!p?.script || !/\/approval\.py$/.test(p.script) || !existsSync(p.script)) {
    log.error('approval script gone', { id: p?.id, kind: p?.kind, path: p?.script, args })
    return { ok: false, message: t('tray.approval.scriptGone') }
  }
  const real = trusted(p.script)
  if (!real) {
    log.error('approval script refused', { id: p.id, kind: p.kind, path: p.script, args })
    return { ok: false, message: t('tray.approval.scriptUntrusted') }
  }
  const cmd = ['python3', real, ...args]
  const argv = existsSync('/bin/zsh') || existsSync('/usr/bin/zsh') ? ['zsh', '-c', 'exec "$@"', 'approval', ...cmd] : cmd
  const started = performance.now()
  const r = await exec(argv, { timeout })
  const ms = Math.round(performance.now() - started)
  const answer = answerIn(r.out) ?? answerIn(r.err)
  const timedOut = !answer && r.exit === null && ms >= timeout
  const result = answer ?? { ok: false, message: failure(r, timedOut) }
  const fields = { id: p.id, kind: p.kind, ok: result.ok, exit: r.exit, ms }
  if (result.ok) log.info('approval ran', fields)
  else
    log.error('approval ran', {
      ...fields,
      cmd: argv,
      message: result.message,
      timedOut,
      stderr: r.err,
      // No JSON answer: what it printed instead.
      ...(answer ? {} : { stdout: r.out }),
    })
  return result
}

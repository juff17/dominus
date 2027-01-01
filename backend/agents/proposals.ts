import { spawn } from 'node:child_process'
import { join } from 'node:path'

import { type JsonRecord, isRecord, maybeNum, num, records } from '../core/json.ts'
import { errCode, logger, warnOnce } from '../core/log.ts'
import { file } from '../core/contract.ts'
import { jsonNames, stateFolder, withFileLock } from '../core/state-file.ts'
import { alivePid, ofProcess, procStart, readStat } from '../core/procfs.ts'
import type { RunResult, Runner } from '../core/proc.ts'

const log = logger('tray')

export const APPROVALS = file('approvals')

export const withProposalLock = <T>(dir: string, id: string, fn: () => T): T => withFileLock(join(dir, `${id}.json`), fn, { log })

export const settledIn = (dir: string): string => `${dir}-settled`

const tryKey = (t: JsonRecord): string => `${num(t.settledAt)} ${String(t.outcome)}`

export function withTries<P extends object>(p: P & { tries?: unknown }, more: readonly JsonRecord[]): P & { tries: JsonRecord[] } {
  const had = records(p.tries)
  const known = new Set(had.map(tryKey))
  return { ...p, tries: [...had, ...more.filter(t => !known.has(tryKey(t)))].sort((a, b) => num(a.settledAt) - num(b.settledAt)) }
}

export function keepSettled(dir: string, name: string, p: JsonRecord): void {
  const settled = stateFolder(settledIn(dir), { pretty: true })
  const had = settled.read(name)
  if (!had.found && !had.missing) throw had.err
  const { pane: _pane, tmux: _tmux, running: _running, ...kept } = p
  settled.write(name, withTries(kept, had.found && isRecord(had.value) ? records(had.value.tries) : []))
}

export function takeOut(dir: string, name: string): boolean {
  const folder = stateFolder(dir)
  const r = folder.read(name)
  if (!r.found && !r.missing) throw r.err
  if (r.found && isRecord(r.value) && records(r.value.tries).length) keepSettled(dir, name, r.value)
  return folder.remove(name)
}

export const ProposalStatus = { Pending: 'pending', Failed: 'failed', Handed: 'handed', Scheduled: 'scheduled' } as const
export type ProposalStatus = (typeof ProposalStatus)[keyof typeof ProposalStatus]
export const Telling = { Sending: 'sending', Failed: 'failed' } as const
export type Telling = (typeof Telling)[keyof typeof Telling]
export type ProposalPr = { url?: string; host?: string; project?: string; forge?: string; repo?: string; ref?: string; title?: string; number?: string | number; isPipeline?: boolean }
export type ProposalJob = { id?: string | number; run_id?: string | number; name?: string; stage?: string; reason?: string; url?: string; pr_number?: string | number }
export type ProposalThread = { url?: string; where?: string; id?: string | number; author?: string; body?: string }
export type ProposalCommit = { sha: string; subject?: string; note?: string; added?: number; removed?: number }
export type ProposalCheck = { ok: boolean; name: string }
export type Proposal = {
  id: string
  kind: string
  status: ProposalStatus
  at?: number
  title?: string
  subject?: string
  action?: string
  detail?: string
  script?: string
  claude_session?: string
  pane?: string
  tmux?: string
  pr?: ProposalPr
  thread?: ProposalThread
  body?: string
  handoff?: string
  comment?: { path: string; line: number; side?: string; sha?: string }
  context?: string
  images?: string[]
  files?: string[]
  is_shown_only?: boolean
  skip_images?: boolean
  no_shots?: string
  body_was?: string
  briefing?: string
  category?: string
  cause?: string
  fix?: string
  commit?: ProposalCommit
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
  base?: string
  from?: string
  pr_title?: string
  onto?: string
  rebase?: string
  fresh?: number
  reason?: string
  authors?: string[]
  isWatched?: boolean
  pushes_to?: string
  scheduled_by?: string
  reported?: boolean
  telling?: string
  job?: ProposalJob
  result?: { message?: string; at?: number; isFinal?: boolean }
}

export const EDITABLE: ReadonlySet<string> = new Set(['reply', 'comment', 'general', 'resolve', 'jira', 'open'])
export const editable = (p: Pick<Proposal, 'kind'>): boolean => EDITABLE.has(p.kind)

export const isFinal = (p: object): boolean => 'status' in p && p.status === ProposalStatus.Failed && 'result' in p && isRecordValue(p.result) && p.result.isFinal === true

const isProposal = (v: unknown): v is Proposal =>
  typeof v === 'object' &&
  v !== null &&
  'id' in v &&
  typeof v.id === 'string' &&
  'kind' in v &&
  typeof v.kind === 'string' &&
  'status' in v &&
  (v.status === 'pending' || v.status === 'failed' || v.status === 'handed' || v.status === 'scheduled') &&
  !isFinal(v)

export const waitsOnYou = (p: Pick<Proposal, 'status'>): boolean => p.status !== ProposalStatus.Handed && p.status !== ProposalStatus.Scheduled

export const MONITORS_ONLY: ReadonlySet<string> = new Set(['manual', 'deploy'])
export const onApprovals = (p: Pick<Proposal, 'kind' | 'status'>): boolean => waitsOnYou(p) && !MONITORS_ONLY.has(p.kind)

export const readApprovals = (dir = APPROVALS): Proposal[] => readProposals(dir).filter(waitsOnYou)

export function readProposalFile(id: string, dir = APPROVALS): Proposal | null {
  if (!/^[\w.-]+$/.test(id)) return null
  const r = stateFolder(dir).read(`${id}.json`)
  if (!r.found) {
    warnOnce(log, 'approval unreadable', r.err, { id })
    return null
  }
  const p = r.value
  return isRecordValue(p) && p.id === id && typeof p.kind === 'string' && typeof p.status === 'string' ? cleanProposal(p as Proposal) : null
}

export function readProposals(dir = APPROVALS): Proposal[] {
  const folder = stateFolder(dir)
  const out: Proposal[] = []
  for (const f of jsonNames(folder, err => warnOnce(log, 'approvals folder unreadable', err, { path: dir }), 'open')) {
    const r = folder.read(f)
    if (!r.found && !r.missing) warnOnce(log, 'approval skipped', r.err, { path: join(dir, f) })
    const p = r.found ? r.value : null
    if (!isProposal(p)) continue
    if (f !== `${p.id}.json`) {
      warnOnce(log, 'approval skipped', new Error('file not named for its id'), { path: join(dir, f), id: p.id })
      continue
    }
    out.push(cleanProposal(p))
  }
  return out
}

const TEXT_FIELDS = ['title', 'subject', 'action', 'detail', 'script', 'claude_session', 'pane', 'tmux', 'body', 'handoff', 'briefing', 'context', 'local', 'remote', 'branch', 'worktree', 'lease', 'head', 'remote_head', 'command', 'onto', 'rebase'] as const
const RECORD_LISTS = ['commits', 'removes', 'checks'] as const
const RECORDS = ['pr', 'thread', 'job', 'comment', 'result', 'commit'] as const
const isRecordValue = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
type Unchecked = Pick<Proposal, 'id' | 'kind'> & { status: string } & Record<string, unknown>
export function cleanProposal(p: Unchecked): Proposal {
  const out: Record<string, unknown> = { ...p }
  for (const k of TEXT_FIELDS) if (k in out && typeof out[k] !== 'string') delete out[k]
  if ('at' in out && maybeNum(out.at) === undefined) delete out.at
  if ('fresh' in out && maybeNum(out.fresh) === undefined) delete out.fresh
  for (const k of RECORD_LISTS) if (k in out) out[k] = Array.isArray(out[k]) ? (out[k] as unknown[]).filter(isRecordValue) : []
  for (const k of RECORDS) if (k in out && !isRecordValue(out[k])) delete out[k]
  if ('images' in out) out.images = Array.isArray(out.images) ? out.images.filter((i): i is string => typeof i === 'string') : []
  for (const [record, keys] of [['pr', ['url', 'repo', 'ref', 'title', 'project', 'forge', 'key']], ['thread', ['url', 'body', 'where', 'author']]] as const) {
    const r = out[record]
    if (isRecordValue(r)) out[record] = Object.fromEntries(Object.entries(r).filter(([k, v]) => !(keys as readonly string[]).includes(k) || typeof v === 'string'))
  }
  return out as Proposal
}

const KILL_AFTER_MS = 5000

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

const startOf = (pid: number): string | undefined => ofProcess(pid, p => procStart(readStat(p)))

export const runningHere = (at: number, by: string) => ({ at, by, pid: process.pid, start: startOf(process.pid) })

export function runningNow(running: unknown): boolean {
  if (!running) return false
  const { pid, start } = running as { pid?: unknown; start?: unknown }
  if (typeof pid !== 'number') return true
  return alivePid(pid) && (typeof start !== 'string' || startOf(pid) === start)
}

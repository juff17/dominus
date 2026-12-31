import { readFileSync, readdirSync, unlinkSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'

import { isFinal, runningNow, withProposalLock } from '../../../agents/proposals.ts'
import { file } from '../../../core/contract.ts'
import { writeAtomic } from '../../../core/json.ts'
import { LockHeld, withLockSync } from '../../../core/lock.ts'
import { errCode, errorMessage, logger, warnOnce } from '../../../core/log.ts'
import type { Forge } from './forge.ts'
import { type Dict, ShapeError, filled, isDict, items, need, opt, show, textIn } from '../../../agents/watching/reply.ts'
import { cacheBase, errFields, isSystemError, stampSession } from '../../../agents/watching/shared.ts'

const LOG = logger('approval')

export const prKey = (forge: Pick<Forge, 'host' | 'project'>, n: number): string => `${forge.host}/${forge.project}#${n}`
export const prBase = (forge: Pick<Forge, 'host' | 'project'>, n: number): string => cacheBase('pr-babysit', `${forge.host}_${forge.project}_${n}`)

const NOTE_KEYS = ['lease_sha', 'worktree', 'clone', 'branch', 'remote', 'base', 'base_remote', 'cleanup', 'follows'] as const
export type Notes = Record<string, string>

export const notesPath = (base: string, session: string): string => `${base}.${session}.notes.json`

export function loadNotes(path: string): Notes {
  let data: unknown
  try {
    data = JSON.parse(readFileSync(path, 'utf8'))
  } catch (err) {
    warnOnce(LOG, 'monitor notes unreadable, so it starts without them', err, { path })
    return {}
  }
  if (!isDict(data)) throw new ShapeError(`${path} doesn't hold an object`)
  return Object.fromEntries(Object.entries(data).filter(([k, v]) => (NOTE_KEYS as readonly string[]).includes(k) && typeof v === 'string')) as Notes
}

const partition = (s: string): [string, boolean, string] => {
  const at = s.indexOf('=')
  return at < 0 ? [s, false, ''] : [s.slice(0, at), true, s.slice(at + 1)]
}

export class NotesError extends Error {}

export function setNotes(path: string, pairs: readonly string[]): Notes {
  for (const pair of pairs) {
    const [key, sep] = partition(pair)
    if (!sep || !(NOTE_KEYS as readonly string[]).includes(key)) throw new NotesError(`--set takes KEY=VALUE with KEY one of ${NOTE_KEYS.join(', ')}: ${JSON.stringify(pair)}`)
  }
  return withLockSync(`${path}.lock`, { staleMs: 5000, log: LOG }, () => {
    const notes = loadNotes(path)
    for (const pair of pairs) {
      const [key, , value] = partition(pair)
      if (value) notes[key] = value
      else delete notes[key]
    }
    writeAtomic(path, JSON.stringify(stampSession(notes)))
    return notes
  })
}

export const showNotes = (notes: Notes): string =>
  NOTE_KEYS.filter(k => k in notes)
    .map(k => `${k} ${notes[k]}`)
    .join(', ')

export const approvalsDir = (): string => file('approvals')

class BadId extends Error {}

function pathOf(pid: unknown): string {
  if (typeof pid !== 'string' || !/^[A-Za-z0-9_-]+$/.test(pid)) throw new BadId(`Not an approval id: ${JSON.stringify(pid ?? null)}`)
  return join(approvalsDir(), `${pid}.json`)
}

export function loadProposal(pid: unknown): Dict | null {
  try {
    const p: unknown = JSON.parse(readFileSync(pathOf(pid), 'utf8'))
    return isDict(p) ? p : null
  } catch (err) {
    if (err instanceof BadId) throw err
    return null
  }
}

function saveProposal(p: Dict): void {
  writeAtomic(pathOf(p.id), JSON.stringify(p, null, 2))
}

export function every(): unknown[] {
  const dir = approvalsDir()
  let names: string[]
  try {
    names = readdirSync(dir).filter(f => f.endsWith('.json'))
  } catch (err) {
    warnOnce(LOG, 'approvals folder unreadable', err, { path: dir })
    return []
  }
  const out: unknown[] = []
  for (const f of names.sort()) {
    try {
      const p: unknown = JSON.parse(readFileSync(join(dir, f), 'utf8'))
      if (isDict(p) && `${p.id}.json` === f) out.push(p)
    } catch (err) {
      warnOnce(LOG, 'approval unreadable', err, { path: join(dir, f) })
    }
  }
  return out
}

function busy(pid: unknown): boolean {
  const now = loadProposal(pid)
  if (now && runningNow(now.running)) {
    LOG.warn('approval already running', { id: pid })
    return true
  }
  return false
}

export function removeProposal(pid: unknown, before?: () => void, isWanted: (p: Dict) => boolean = () => true): boolean {
  const path = pathOf(pid)
  return withProposalLock(approvalsDir(), String(pid), () => {
    const now = loadProposal(pid)
    if (busy(pid) || (now && !isWanted(now))) return false
    before?.()
    try {
      unlinkSync(path)
    } catch (err) {
      if (errCode(err) !== 'ENOENT') throw err
    }
    return true
  })
}

export type Outcome = { text: string; ran: boolean; follows?: boolean }
export type Tell = (o: Outcome) => void

export const WARNED = new Set<string>()
const firstTime = (...what: string[]): boolean => {
  const key = what.join('\0')
  if (WARNED.has(key)) return false
  WARNED.add(key)
  return true
}

const canRetry = (e: unknown): boolean => isSystemError(e) || e instanceof LockHeld
const unreadable = (e: unknown): boolean => e instanceof BadId || e instanceof ShapeError || e instanceof TypeError

export function outcomes(key: string, session: string, tell?: Tell): Outcome[] {
  const events: Outcome[] = []
  for (const p of every()) {
    if (!isDict(p) || !isDict(p.pr) || p.pr.key !== key || p.session !== session) continue
    const pid = show(p.id)
    let event: Outcome | null
    try {
      event = outcome(p, tell)
    } catch (err) {
      event = null
      if (unreadable(err)) {
        if (firstTime('unreadable', pid)) {
          LOG.warn('proposal unreadable', { id: pid, ...errFields(err) })
          event = { text: `proposal ${pid} can't be read (${errorMessage(err)}); withdraw it with the withdraw_proposal tool (id ${pid})`, ran: false }
          tell?.(event)
        }
      } else if (canRetry(err)) {
        if (firstTime('unsettled', pid)) LOG.warn('outcome not settled', { id: pid, ...errFields(err) })
      } else throw err
    }
    if (event) events.push(event)
  }
  return events
}

function outcome(p: Dict, tell?: Tell): Outcome | null {
  if (p.status === 'scheduled') {
    if (filled(p.reported)) return null
    const r = filled(p.result) ? p.result : {}
    const event = { text: `${show(need(p, 'kind'))} ${show(need(p, 'id'))} (${show(need(p, 'title'))}) scheduled: ${show(opt(r, 'message', ''))}. Dominus runs it then; don't propose it again`, ran: false }
    return markReported(p, () => tell?.(event), 'scheduled') ? event : null
  }
  if (p.status === 'pending' || filled(p.reported)) {
    if (filled(p.reported) && (p.status !== 'failed' || isFinal(p))) removeProposal(need(p, 'id'))
    return null
  }
  const r = filled(p.result) ? p.result : {}
  const what = `${show(need(p, 'kind'))} ${show(need(p, 'id'))} (${show(need(p, 'title'))})`
  const status = need(p, 'status')
  let event: Outcome | null = null
  if (p.kind === 'follow' && (status === 'done' || status === 'rejected')) {
    const isDone = status === 'done'
    event = { text: `${what} ${isDone ? 'approved: this watch goes on, and its next events are about that pipeline' : 'rejected by the user: the watch ends'}`, ran: isDone, follows: isDone }
  } else if (status === 'done') {
    const edited = filled(p.edited) ? ` with the ${show(need(p, 'kind'))} as the user edited it` : ''
    event = { text: `${what} approved${edited}: ${show(opt(r, 'message', ''))}`, ran: true }
  } else if (status === 'failed') {
    const next = isFinal(p)
      ? "It can't be tried again, so it left Approvals; go by the newest head's pipeline"
      : opt(r, 'isForUser', false) === true
        ? "Don't propose it again: the user checks whether it's there, and tries again from Approvals"
        : 'Work out why, fix what you can, and propose it again'
    event = { text: `${what} failed: ${show(opt(r, 'message', ''))}. ${next}`, ran: false }
  } else if (status === 'rejected') {
    event = { text: `${what} rejected by the user; keep it for the briefing`, ran: false }
  } else if (status === 'handed' && need(p, 'kind') === 'move') {
    const onto = show(need(p, 'onto'))
    event = {
      text: `${what} approved: rebase ${show(need(p, 'local'))} onto ${onto} (git rebase --onto ${onto} ${show(need(p, 'lease'))}), run lint and tests, save the new lease_sha, then propose the push`,
      ran: false,
    }
  } else if (status === 'handed') {
    const shas = items(opt(r, 'drop', []), 'drop')
      .map(s => textIn(s, 'a dropped commit').slice(0, 7))
      .join(' ')
    event = { text: `${what} approved without ${shas}: drop those commits from ${show(need(p, 'local'))}, run lint and tests, then propose the push again`, ran: false }
  }
  const told = () => {
    if (tell && event) tell(event)
  }
  if (status === 'failed' && !isFinal(p)) return markReported(p, told) ? event : null
  return removeProposal(need(p, 'id'), told) ? event : null
}

function markReported(p: Dict, before: () => void, status = 'failed'): boolean {
  pathOf(p.id)
  return withProposalLock(approvalsDir(), String(p.id), () => {
    if (busy(p.id)) return false
    const now = loadProposal(p.id)
    if (now?.status !== status || !deepEq(now.result, p.result) || filled(now.reported)) return false
    before()
    now.reported = true
    saveProposal(now)
    return true
  })
}

function deepEq(a: unknown, b: unknown): boolean {
  if (isDict(a) && isDict(b)) {
    const ka = Object.keys(a)
    return ka.length === Object.keys(b).length && ka.every(k => Object.hasOwn(b, k) && deepEq(a[k], b[k]))
  }
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => deepEq(x, b[i]))
  return (a ?? null) === (b ?? null)
}

const BABYSIT_KINDS: ReadonlySet<string> = new Set(['reply', 'push', 'retry', 'manual', 'deploy', 'move', 'follow'])
export function babysits(p: Dict): boolean {
  const script = p.script
  if (typeof script === 'string') return basename(dirname(dirname(script))) === 'pr-babysit'
  const kind = p.kind
  return typeof kind === 'string' && BABYSIT_KINDS.has(kind)
}

const withdraw = (key: string, why: string, pick: (p: Dict) => boolean): string[] => withdrawWhere(p => p.pr.key === key, why, pick)

function withdrawWhere(ofKey: (p: Dict & { pr: Dict }) => boolean, why: string, pick: (p: Dict) => boolean): string[] {
  const gone: string[] = []
  for (const p of every()) {
    if (!isDict(p) || !isDict(p.pr) || !ofKey(p as Dict & { pr: Dict }) || !pick(p)) continue
    const pid = show(p.id)
    try {
      if (removeProposal(pid)) {
        gone.push(pid)
        LOG.info('proposal expired', { id: pid, kind: p.kind, why })
      }
    } catch (err) {
      if (err instanceof BadId || canRetry(err)) LOG.warn('proposal not expired', { id: pid, ...errFields(err) })
      else throw err
    }
  }
  return gone
}

export const expire = (key: string, why: string): string[] => withdraw(key, why, p => ['pending', 'failed', 'handed', 'scheduled'].includes(p.status as string) && babysits(p))

export const dropFollow = (key: string, why: string): string[] => withdraw(key, why, p => p.kind === 'follow' && p.status === 'pending')

const JOB_KINDS: ReadonlySet<unknown> = new Set(['retry', 'manual', 'deploy'])

export function supersede(key: string, head: string): string[] {
  const hash = key.lastIndexOf('#')
  const runs = hash > 0 ? `${key.slice(0, hash)}/pipelines/` : null
  const n = key.slice(hash + 1)
  const ofPr = (p: Dict & { pr: Dict }): boolean => p.pr.key === key || (runs !== null && String(p.pr.key).startsWith(runs) && isDict(p.job) && String(p.job.pr_number ?? '') === n)
  return withdrawWhere(ofPr, 'superseded', p => {
    const sha = isDict(p.job) ? p.job.sha : null
    return (p.status === 'pending' || p.status === 'scheduled' || p.status === 'failed') && JOB_KINDS.has(p.kind) && typeof sha === 'string' && sha !== '' && sha !== head
  })
}

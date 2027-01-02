import { createHash } from 'node:crypto'
import { basename, dirname } from 'node:path'
import { ProposalStatus, type Telling, isFinal, runningNow } from '../../agents/proposals.ts'
import { type Dict, ShapeError, filled, isDict, items, need, opt, show, textIn } from '../../agents/watching/reply.ts'
import { num } from '../../core/json.ts'
import { LockHeld } from '../../core/lock.ts'
import { errorMessage, logger } from '../../core/log.ts'
import { JobKind } from './babysit-kinds.ts'
import { type Store, fileStore } from './engine.ts'
import type { Stored } from './types.ts'

const log = logger('approval')

export type Outcome = { id: string; seen: string; text: string; ran: boolean; follows?: boolean; isUnreadable?: true }
export type Withdrawal = { what: 'everything' | 'follow'; pr: string } | { what: 'older'; pr: string; head: string } | { what: 'question'; proposalId: string }

type Said = Omit<Outcome, 'id' | 'seen'>

const seenOf = (p: Dict): string => createHash('sha256').update(JSON.stringify([p.status, p.result ?? null])).digest('hex').slice(0, 16)
const isGone = (p: Dict): boolean => filled(p.reported) && p.status !== 'scheduled' && (p.status !== 'failed' || isFinal(p))

function saidOf(p: Dict): Said | null {
  if (p.status === 'pending' || filled(p.reported)) return null
  const r = filled(p.result) ? p.result : {}
  const what = `${show(need(p, 'kind'))} ${show(need(p, 'id'))} (${show(need(p, 'title'))})`
  const said = show(opt(r, 'message', ''))
  const status = need(p, 'status')
  if (status === 'scheduled') return { text: `${what} scheduled: ${said}. Dominus runs it then; don't propose it again`, ran: false }
  if (p.kind === 'follow' && (status === 'done' || status === 'rejected')) {
    const isDone = status === 'done'
    return { text: `${what} ${isDone ? 'approved: this watch goes on, and its next events are about that pipeline' : 'rejected by the user: the watch ends'}`, ran: isDone, follows: isDone }
  }
  if (status === 'done') return { text: `${what} approved${filled(p.edited) ? ` with the ${show(need(p, 'kind'))} as the user edited it` : ''}: ${said}`, ran: true }
  if (status === 'failed') return { text: `${what} failed: ${said}. ${afterFailure(p, r)}`, ran: false }
  if (status === 'rejected') return { text: `${what} rejected by the user; keep it for the briefing`, ran: false }
  if (status !== 'handed') return null
  if (need(p, 'kind') === 'move') {
    const onto = show(need(p, 'onto'))
    return { text: `${what} approved: rebase ${show(need(p, 'local'))} onto ${onto} (git rebase --onto ${onto} ${show(need(p, 'lease'))}), run the checks the change reaches, save the new lease_sha, then propose the push`, ran: false }
  }
  const shas = items(opt(r, 'drop', []), 'drop')
    .map(s => textIn(s, 'a dropped commit').slice(0, 7))
    .join(' ')
  return { text: `${what} approved without ${shas}: drop those commits from ${show(need(p, 'local'))}, run the checks the change reaches, then propose the push again`, ran: false }
}

function afterFailure(p: Dict, r: unknown): string {
  if (isFinal(p)) return "It can't be tried again, so it left Approvals; go by the newest head's pipeline"
  if (opt(r, 'isForUser', false) === true) return "Don't propose it again: the user checks whether it's there, and tries again from Approvals"
  return 'Work out why, fix what you can, and propose it again'
}

const BABYSIT_KINDS: ReadonlySet<string> = new Set(['reply', 'push', 'retry', 'manual', 'deploy', 'move', 'follow'])
export function babysits(p: Dict): boolean {
  const script = p.script
  if (typeof script === 'string') return basename(dirname(dirname(script))) === 'pr-babysit'
  return typeof p.kind === 'string' && BABYSIT_KINDS.has(p.kind)
}

const JOB_KINDS: ReadonlySet<unknown> = new Set(['retry', 'manual', 'deploy'])
const WAITS: ReadonlySet<unknown> = new Set(['pending', 'failed', 'handed', 'scheduled'])
const isAnswered = (p: Dict): boolean => p.status === 'done' || p.status === 'rejected'

type OfPr = Dict & { pr: Dict }

function isOlder(p: OfPr, pr: string, head: string): boolean {
  const hash = pr.lastIndexOf('#')
  const runs = hash > 0 ? `${pr.slice(0, hash)}/pipelines/` : null
  const isOfPr = p.pr.key === pr || (runs !== null && String(p.pr.key).startsWith(runs) && isDict(p.job) && String(p.job.pr_number ?? '') === pr.slice(hash + 1))
  const sha = isDict(p.job) ? p.job.sha : null
  return isOfPr && WAITS.has(p.status) && p.status !== 'handed' && JOB_KINDS.has(p.kind) && typeof sha === 'string' && sha !== '' && sha !== head
}

function isWithdrawn(p: Dict, w: Withdrawal): boolean {
  if (w.what === 'question') return p.id === w.proposalId && !isAnswered(p)
  if (!isDict(p.pr)) return false
  if (w.what === 'older') return isOlder(p as OfPr, w.pr, w.head)
  if (p.pr.key !== w.pr) return false
  return w.what === 'follow' ? p.kind === 'follow' && p.status === 'pending' : WAITS.has(p.status) && babysits(p)
}

export type HandBack = { p: Stored; outcome: Outcome }

export type Watched = {
  isRetryScheduled: (pr: string) => boolean
  handBacks: () => HandBack[]
  telling: (id: string, seen: string, now: Telling | null) => boolean
  heard: (id: string) => boolean
  outcomes: (pr: string, sessions: string | readonly string[]) => Outcome[]
  told: (id: string, seen: string) => boolean
  withdraw: (w: Withdrawal, before?: number) => string[]
}

export function watched(store: Store = fileStore()): Watched {
  const remove = (id: string, isWanted: (p: Stored) => boolean): boolean =>
    store.locked(id, () => {
      const now = store.load(id)
      if (!now || runningNow(now.running) || !isWanted(now)) return false
      return store.takeOut(id)
    })

  function tried(id: string, message: string, act: () => boolean): boolean {
    try {
      return act()
    } catch (err) {
      if (!(err instanceof LockHeld)) throw err
      log.warn(message, { id, err: errorMessage(err) })
      return false
    }
  }

  function settle(id: string, seen: string): boolean {
    const now = store.load(id)
    if (!now || runningNow(now.running) || filled(now.reported) || seenOf(now) !== seen) return false
    if (now.status === 'scheduled' || (now.status === 'failed' && !isFinal(now))) store.save({ ...now, reported: true })
    else store.takeOut(id)
    return true
  }

  const isToTell = (p: Stored | null): p is Stored => p?.status === ProposalStatus.Handed && !filled(p.reported)

  function mark(id: string, isWanted: (p: Stored) => boolean, change: (p: Stored) => Stored): boolean {
    return tried(id, 'hand-back not marked', () =>
      store.locked(id, () => {
        const now = store.load(id)
        if (!isToTell(now) || !isWanted(now)) return false
        store.save(change(now))
        return true
      }),
    )
  }

  function outcomeOf(p: Stored): Outcome[] {
    const of = { id: show(p.id), seen: seenOf(p) }
    try {
      const said = saidOf(p)
      return said ? [{ ...of, ...said }] : []
    } catch (err) {
      if (!(err instanceof ShapeError || err instanceof TypeError)) throw err
      return [{ ...of, text: `proposal ${of.id} can't be read (${errorMessage(err)}); withdraw it with the withdraw_proposal tool (id ${of.id})`, ran: false, isUnreadable: true }]
    }
  }

  return {
    isRetryScheduled: pr => store.every({ pr }).some(p => p.pr?.key === pr && p.kind === JobKind.Retry && p.status === ProposalStatus.Scheduled),
    handBacks: () =>
      store.every('open').flatMap(p => {
        const [outcome] = isToTell(p) && !runningNow(p.running) ? outcomeOf(p) : []
        return outcome && !outcome.isUnreadable ? [{ p, outcome }] : []
      }),
    telling: (id, seen, now) =>
      mark(
        id,
        p => seenOf(p) === seen,
        ({ telling: _, ...p }) => ({ ...(p as Stored), ...(now ? { telling: now } : {}) }),
      ),
    heard: id =>
      mark(
        id,
        () => true,
        p => ({ ...p, reported: true }),
      ),
    outcomes: (pr, sessions) =>
      store.every({ pr }).flatMap(p => {
        if (!isDict(p.pr) || p.pr.key !== pr || ![sessions].flat().includes(p.session) || runningNow(p.running)) return []
        if (!isGone(p)) return outcomeOf(p)
        tried(p.id, 'told outcome not removed', () => remove(p.id, isGone))
        return []
      }),
    told: (id, seen) =>
      tried(id, 'outcome not settled', () => store.locked(id, () => settle(id, seen))),
    withdraw: (w, before = Number.POSITIVE_INFINITY) => {
      const why = w.what === 'older' ? 'superseded' : w.what
      const isWanted = (p: Stored): boolean => num(p.at) <= before && isWithdrawn(p, w)
      return store.every().flatMap(p => {
        if (!isWanted(p) || !tried(p.id, 'proposal not withdrawn', () => remove(p.id, isWanted))) return []
        log.info('proposal expired', { id: p.id, kind: p.kind, why })
        return [p.id]
      })
    },
  }
}

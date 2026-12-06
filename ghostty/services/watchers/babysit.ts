// pr-babysit's watcher side of a babysit: where it keeps its files, the
// facts the session saves with --set, and the [approval] events for its
// settled proposals, which it then clears or marks as told.
//
// dominusd's store (services/proposals/engine.ts) writes the same proposal
// files, and this keeps their shape. No file lock is taken around a change.
// What one would keep from happening here is changing a proposal while an
// approval of it runs, and an approval marks that in the file (`running`,
// with its pid: runningNow), so that is what's checked instead.

import { readFileSync, readdirSync, unlinkSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'

import { runningNow } from '../../agents/proposals.ts'
import { file } from '../../core/contract.ts'
import { writeAtomic } from '../../core/json.ts'
import { withLockSync } from '../../core/lock.ts'
import { errCode, logger } from '../../core/log.ts'
import type { Forge } from './forge.ts'
import { PyError, type Dict, attributeError, errFields, get, head, isDict, isOsError, item, iter, join as pyJoin, or, pyEq, pyJson, pyName, pyMessage, pyRepr, pyStr, truthy, typeError, typeName } from './py.ts'
import { cacheBase, stampSession } from './shared.ts'

// The approval component, which these lines are found under.
export const LOG = logger('approval')

export const prKey = (forge: Pick<Forge, 'host' | 'project'>, n: number): string => `${forge.host}/${forge.project}#${n}`
export const prBase = (forge: Pick<Forge, 'host' | 'project'>, n: number): string => cacheBase('pr-babysit', `${forge.host}_${forge.project}_${n}`)

// ------------------------------------------------------------ notes

// What the agent records with --set, in a file apart from the state, since
// the running watcher rewrites the state every poll and would undo a --set.
// base and base_remote are the branch the PR merges into and the PR repo's
// own remote. The watcher saves them so a push lists only its own commits.
export const NOTE_KEYS = ['lease_sha', 'worktree', 'clone', 'branch', 'remote', 'base', 'base_remote'] as const
export type Notes = Record<string, string>

export const notesPath = (base: string, session: string): string => `${base}.${session}.notes.json`

export function loadNotes(path: string): Notes {
  let data: unknown
  try {
    data = JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return {}
  }
  if (!isDict(data)) throw attributeError(data, 'items')
  return Object.fromEntries(Object.entries(data).filter(([k, v]) => (NOTE_KEYS as readonly string[]).includes(k) && typeof v === 'string')) as Notes
}

const partition = (s: string): [string, boolean, string] => {
  const at = s.indexOf('=')
  return at < 0 ? [s, false, ''] : [s.slice(0, at), true, s.slice(at + 1)]
}

// Saves KEY=VALUE pairs (an empty VALUE clears the key) and returns what is
// saved now. Throws a ValueError for a pair it doesn't take, saving nothing.
export function setNotes(path: string, pairs: readonly string[]): Notes {
  for (const pair of pairs) {
    const [key, sep] = partition(pair)
    if (!sep || !(NOTE_KEYS as readonly string[]).includes(key)) throw new PyError('ValueError', `--set takes KEY=VALUE with KEY one of ${NOTE_KEYS.join(', ')}: ${pyRepr(pair)}`)
  }
  // The agent's --set and the watcher saving the branch and remote can run
  // at once: read, change and write under one lock, so neither loses the
  // other's keys.
  return withLockSync(`${path}.lock`, { staleMs: 5000, log: LOG }, () => {
    const notes = loadNotes(path)
    for (const pair of pairs) {
      const [key, , value] = partition(pair)
      if (value) notes[key] = value
      else delete notes[key]
    }
    writeAtomic(path, pyJson(stampSession(notes)))
    return notes
  })
}

export const showNotes = (notes: Notes): string =>
  NOTE_KEYS.filter(k => k in notes)
    .map(k => `${k} ${notes[k]}`)
    .join(', ')

// ------------------------------------------------------------ the store

export const approvalsDir = (): string => file('approvals')

// A proposal's file, refusing an id that could name another file.
function pathOf(pid: unknown): string {
  const s = truthy(pid) ? pid : ''
  if (typeof s !== 'string') throw typeError(`expected string or bytes-like object, got '${typeName(s)}'`)
  if (!/^[A-Za-z0-9_-]+$/.test(s)) throw new PyError('SystemExit', `Not an approval id: ${pyRepr(pid)}`)
  return join(approvalsDir(), `${s}.json`)
}

export function loadProposal(pid: unknown): Dict | null {
  try {
    const p: unknown = JSON.parse(readFileSync(pathOf(pid), 'utf8'))
    return isDict(p) ? p : null
  } catch (err) {
    if (err instanceof PyError && err.type === 'SystemExit') throw err
    return null
  }
}

function saveProposal(p: Dict): void {
  writeAtomic(pathOf(p.id), pyJson(p, 2))
}

// Every proposal on file, whatever its shape. One that can't be read is
// left out.
export function every(): unknown[] {
  const dir = approvalsDir()
  let names: string[]
  try {
    names = readdirSync(dir).filter(f => f.endsWith('.json'))
  } catch {
    return []
  }
  const out: unknown[] = []
  for (const f of names.sort()) {
    try {
      out.push(JSON.parse(readFileSync(join(dir, f), 'utf8')))
    } catch {
      // Half written or gone since the listing: the next check reads it.
    }
  }
  return out
}

// Whether an approval of the proposal runs right now, which leaves it be.
function busy(pid: unknown): boolean {
  const now = loadProposal(pid)
  if (now && runningNow(now.running)) {
    LOG.warn('approval already running', { id: pid })
    return true
  }
  return false
}

// Removes a proposal, unless an approval of it is running. `before` runs
// just ahead of the removal, so what it tells is never told for a proposal
// an approval has since changed.
export function removeProposal(pid: unknown, before?: () => void): boolean {
  const path = pathOf(pid)
  if (busy(pid)) return false
  before?.()
  try {
    unlinkSync(path)
  } catch (err) {
    if (errCode(err) !== 'ENOENT') throw err
  }
  return true
}

// ------------------------------------------------------------ outcomes

// One [approval] event. `ran` is true when the approval ran on the PR (a
// push, a reply, a retry), so the watcher polls it again at once.
export type Outcome = { text: string; ran: boolean }
export type Tell = (o: Outcome) => void

// What outcomes() has warned about, for the watcher's life, as it checks
// every couple of seconds.
export const WARNED = new Set<string>()
const firstTime = (...what: string[]): boolean => {
  const key = what.join('\0')
  if (WARNED.has(key)) return false
  WARNED.add(key)
  return true
}

const unreadable = (e: unknown): boolean =>
  (e instanceof PyError && ['SystemExit', 'KeyError', 'TypeError', 'AttributeError'].includes(e.type)) || (!(e instanceof PyError) && e instanceof TypeError)

// Settled proposals of this babysit the session hasn't heard about. Each is
// told once. Settled ones other than failures then leave, a failure staying
// in the tray until it's proposed again or dismissed. `tell` gets each one
// before its proposal is removed or saved as told: a watcher stopped in
// between tells it again next time, where telling after would lose it.
export function outcomes(key: string, session: string, tell?: Tell): Outcome[] {
  const events: Outcome[] = []
  for (const p of every()) {
    if (!isDict(p) || !isDict(p.pr) || get(p.pr, 'key') !== key || get(p, 'session') !== session) continue
    // One that can't be read or settled mustn't cost the others their events.
    const pid = pyStr(get(p, 'id'))
    let event: Outcome | null
    try {
      event = outcome(p, tell)
    } catch (err) {
      event = null
      if (unreadable(err)) {
        if (firstTime('unreadable', pid)) {
          LOG.warn('proposal unreadable', { id: pid, ...errFields(err) })
          event = { text: `proposal ${pid} can't be read (${pyName(err)}: ${pyMessage(err)}); withdraw it with the withdraw_proposal tool (id ${pid})`, ran: false }
          tell?.(event)
        }
      } else if (isOsError(err)) {
        // Told once its file is settled, so the next check tries again.
        if (firstTime('unsettled', pid)) LOG.warn('outcome not settled', { id: pid, ...errFields(err) })
      } else throw err
    }
    if (event) events.push(event)
  }
  return events
}

// The Outcome for one settled proposal, or null, and the proposal saved as
// told or removed, after `tell` has had it.
export function outcome(p: Dict, tell?: Tell): Outcome | null {
  if (get(p, 'status') === 'pending' || truthy(get(p, 'reported'))) {
    if (truthy(get(p, 'reported')) && get(p, 'status') !== 'failed') removeProposal(item(p, 'id'))
    return null
  }
  const r = or(get(p, 'result'), {})
  const what = `${pyStr(item(p, 'kind'))} ${pyStr(item(p, 'id'))} (${pyStr(item(p, 'title'))})`
  const status = item(p, 'status')
  let event: Outcome | null = null
  if (status === 'done') {
    const edited = truthy(get(p, 'edited')) ? ` with the ${pyStr(item(p, 'kind'))} as the user edited it` : ''
    event = { text: `${what} approved${edited}: ${pyStr(get(r, 'message', ''))}`, ran: true }
  } else if (status === 'failed') {
    event = { text: `${what} failed: ${pyStr(get(r, 'message', ''))}. Work out why, fix what you can, and propose it again`, ran: false }
  } else if (status === 'rejected') {
    event = { text: `${what} rejected by the user; keep it for the briefing`, ran: false }
  } else if (status === 'handed' && item(p, 'kind') === 'move') {
    const onto = pyStr(item(p, 'onto'))
    event = {
      text: `${what} approved: rebase ${pyStr(item(p, 'local'))} onto ${onto} (git rebase --onto ${onto} ${pyStr(item(p, 'lease'))}), run lint and tests, save the new lease_sha, then propose the push`,
      ran: false,
    }
  } else if (status === 'handed') {
    const shas = pyJoin(' ', iter(get(r, 'drop', [])).map(s => head(s, 7)))
    event = { text: `${what} approved without ${shas}: drop those commits from ${pyStr(item(p, 'local'))}, run lint and tests, then propose the push again`, ran: false }
  }
  const told = () => {
    if (tell && event) tell(event)
  }
  if (status === 'failed') return markReported(p, told) ? event : null
  // One being approved right now keeps its file, and is told next time.
  return removeProposal(item(p, 'id'), told) ? event : null
}

// Saves a failed proposal as told, unless that approval is running or the
// proposal changed since it was read: what to tell then is its new outcome.
function markReported(p: Dict, before: () => void): boolean {
  if (busy(p.id)) return false
  const now = loadProposal(p.id)
  if (now?.status !== 'failed' || !deepEq(now.result, p.result) || truthy(now.reported)) return false
  before()
  now.reported = true
  saveProposal(now)
  return true
}

function deepEq(a: unknown, b: unknown): boolean {
  if (isDict(a) && isDict(b)) {
    const ka = Object.keys(a)
    return ka.length === Object.keys(b).length && ka.every(k => Object.hasOwn(b, k) && deepEq(a[k], b[k]))
  }
  return pyEq(a, b)
}

// Whether pr-babysit proposed it: one naming another skill's script is that
// skill's to settle. One with no script, as every proposal dominusd makes,
// counts as the babysit's when it's for the babysit's own PR key.
// The kinds a babysitter proposes: a reviewer's comment or a tester's Jira
// comment on the same PR is theirs, and outlives the babysit. A file from
// before dominusd made proposals names the skill's script instead.
const BABYSIT_KINDS: ReadonlySet<string> = new Set(['reply', 'push', 'retry', 'manual', 'deploy', 'move'])
export function babysits(p: Dict): boolean {
  const script = get(p, 'script')
  if (typeof script === 'string') return basename(dirname(dirname(script))) === 'pr-babysit'
  const kind = get(p, 'kind')
  return typeof kind === 'string' && BABYSIT_KINDS.has(kind)
}

// Removes the PR's pending, failed and handed-back proposals, from every
// babysit session, once the PR merged or closed and none can still apply.
// One being approved right now is left to finish. Returns the ids removed.
export function expire(key: string, why: string): string[] {
  const gone: string[] = []
  for (const p of every()) {
    if (!isDict(p) || !isDict(p.pr) || get(p.pr, 'key') !== key || !['pending', 'failed', 'handed'].includes(get(p, 'status') as string)) continue
    if (!babysits(p)) continue
    const pid = pyStr(get(p, 'id'))
    try {
      if (removeProposal(pid)) {
        gone.push(pid)
        LOG.info('proposal expired', { id: pid, kind: get(p, 'kind'), why })
      }
    } catch (err) {
      if ((err instanceof PyError && err.type === 'SystemExit') || isOsError(err)) LOG.warn('proposal not expired', { id: pid, ...errFields(err) })
      else throw err
    }
  }
  return gone
}

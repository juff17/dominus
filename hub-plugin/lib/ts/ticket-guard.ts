// The ticket guard's rules (hooks/ticket-guard.ts runs them on the tracker's
// transition, edit and comment tools): holds a session the hub started for a
// ticket to the ticket-work skill's tracker rules. It allows one move per
// session and edits that set only the assignee, and denies the rest with a
// reason the model reads.
//
// A ticket session is one whose first prompt holds /dominus:ticket-work,
// which is how the desktop app's Tickets screen starts it. Review and test sessions
// (/dominus:review, /dominus:test) only read the ticket: they may not move or
// edit it. None of them posts a comment: a comment is proposed, and the hub
// posts exactly the approved text itself, so every comment tool is denied.
// Any other session is left alone. A bug here must never block the user, so
// any error allows the call and logs.

import { closeSync, constants, ftruncateSync, mkdirSync, openSync, readFileSync, rmdirSync, statSync, writeSync } from 'node:fs'
import { dir, joinPath } from './contract.ts'
import { logger } from './log.ts'

export const LOG = logger('ticket_guard')

type Skill = 'work' | 'review' | 'test'
type Args = Record<string, unknown>
type Claim = Record<string, unknown>

// The skill a session was started on, by its first prompt's slash command.
const MARKS = new Map<string, Skill>([
  ['/dominus:ticket-work', 'work'],
  ['/dominus:review', 'review'],
  ['/dominus:test', 'test'],
])
const SKILLS: Record<Skill, string> = { work: 'ticket-work', review: 'review', test: 'test' }
const MOVE = 'transitionJiraIssue'
const EDIT = 'editJiraIssue'
const COMMAND_NAME = /<command-name>\s*(\S+?)\s*<\/command-name>/
// The label the hub puts over what was typed: My prompt:, My todo:, My ticket:.
const LABEL_LINE = /^My [a-z]+:$/
// transitionJiraIssue arguments that say which move, not a field it sets.
const MOVE_ARGS = new Set(['transition', 'transitionId', 'transitionName'])
// The comment tool's name before the v2 server, and on it (which also edits
// a comment).
const COMMENTS = new Set(['addCommentToJiraIssue', 'addOrEditJiraIssueComment'])
// editJiraIssue arguments that name the issue or shape the call, not a field
// it sets.
const NOT_FIELDS = new Set([
  'cloudId', 'issueIdOrKey', 'issueKey', 'issueId', 'contentFormat', 'responseContentFormat', 'notifyUsers',
  'returnIssue', 'expand', 'actionSource',
])
// editJiraIssue arguments that hold fields by name.
const FIELD_GROUPS = new Set(['fields', 'update', 'additional_fields'])
// executeWrite and executeDestructive run a deferred tool by name, so a move
// or an edit can come through either of them too.
const EXECUTE = new Set(['executeWrite', 'executeDestructive'])
const INNER_NAME = ['toolName', 'tool_name', 'tool', 'name']
const INNER_ARGS = ['inputs', 'arguments', 'args', 'input', 'toolInput', 'params', 'parameters']

export const MOVE_REASON =
  'This session already moved the ticket once, and the ticket-work skill allows one move: to the ' +
  'started column. People move it on after review, so leave its status as it is. If the user wants ' +
  'it moved, tell them to move it in the tracker.'
const readOnlyReason = (skill: string): string =>
  `The ${skill} skill only reads the ticket: it never moves or edits it. People move it on after ` +
  'review. If the user wants it changed, tell them to change it in the tracker.'
export const REVIEW_COMMENT_REASON =
  "The review skill doesn't comment on the ticket: findings go to the PR through approvals, or into the report."
const commentReason = (skill: string): string =>
  `The ${skill} skill doesn't post to the ticket itself: propose the comment with the dominus MCP tool ` +
  'propose_jira, and the hub posts exactly the text the user approves.'
const commentEditReason = (skill: string): string =>
  `The ${skill} skill never edits a comment already on the ticket. If the user wants one changed, ` +
  'tell them to change it in the tracker.'
const editReason = (fields: string[]): string =>
  `The ticket-work skill only sets the assignee, and this edit also sets ${fields.join(', ')}. Leave the ticket's ` +
  'other fields as they are. If the user wants them changed, tell them to change them in the tracker.'

const isDict = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const get = (d: Record<string, unknown>, key: string): unknown => (Object.hasOwn(d, key) ? d[key] : undefined)

// Python's truthiness, for values out of JSON.
function truthy(v: unknown): boolean {
  if (v === null || v === undefined || v === false || v === 0 || v === '') return false
  if (Array.isArray(v)) return v.length > 0
  if (typeof v === 'object') return Object.keys(v).length > 0
  return true
}

// `a or b`, as Python's or picks.
const or = (...values: unknown[]): unknown => values.find(truthy) ?? values.at(-1)

// MCP clients sometimes pass an object argument as a JSON string.
function parsed(value: unknown): unknown {
  if (typeof value !== 'string') return value
  try {
    return JSON.parse(value)
  } catch {
    return value
  }
}

const lastPart = (name: string): string => name.slice(name.lastIndexOf('__') < 0 ? 0 : name.lastIndexOf('__') + 2)

// The tracker tool a call runs and its arguments, looking inside
// executeWrite and executeDestructive.
function unwrap(tool: string, args: Args): [string, Args] {
  const name = lastPart(tool)
  if (!EXECUTE.has(name)) return [name, args]
  const innerKey = INNER_NAME.find(k => typeof get(args, k) === 'string')
  const inner = innerKey === undefined ? '' : (get(args, innerKey) as string)
  const argsKey = INNER_ARGS.find(k => Object.hasOwn(args, k))
  const innerArgs = argsKey === undefined ? {} : parsed(args[argsKey])
  return [lastPart(inner), isDict(innerArgs) ? innerArgs : {}]
}

// A transcript's entries, one JSON object a line. A line that doesn't parse
// is skipped: the last one may be half written while Claude appends.
function entries(path: string): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = []
  for (const line of readFileSync(path, 'utf8').split(/\r\n|\r|\n/)) {
    let entry: unknown
    try {
      entry = JSON.parse(line)
    } catch {
      continue
    }
    if (isDict(entry)) out.push(entry)
  }
  return out
}

function blocks(entry: Record<string, unknown>): Record<string, unknown>[] {
  const message = get(entry, 'message')
  const content = isDict(message) ? get(message, 'content') : undefined
  if (typeof content === 'string') return [{ type: 'text', text: content }]
  return Array.isArray(content) ? content.filter(isDict) : []
}

// str.splitlines(): every line break Python knows, no empty last line.
function splitlines(text: string): string[] {
  const lines = text.split(/\r\n|[\n\r\v\f\x1c\x1d\x1e\x85\u2028\u2029]/)
  if (lines.at(-1) === '') lines.pop()
  return lines
}

// Which of MARKS a first prompt runs: as a slash command typed
// (<command-name>), as the hub sends one with claude --bg (its first word),
// or as typed under the hub's paragraph (the line after "My prompt:", the
// hub's settings/prompts.ts compose). A mention anywhere else, such as the
// user's own instructions for the role, says nothing.
function skillOf(text: unknown): Skill | null {
  if (typeof text !== 'string') throw new TypeError('prompt text is not a string')
  const typed = COMMAND_NAME.exec(text)
  if (typed) return MARKS.get(typed[1]) ?? null
  const lines = splitlines(text.trimStart())
  const starts = [...lines.slice(0, 1), ...lines.slice(0, -1).flatMap((line, i) => (LABEL_LINE.test(line) ? [lines[i + 1]] : []))]
  for (const line of starts) {
    const first = line.trim().split(/\s+/)[0]
    const skill = first ? MARKS.get(first) : undefined
    if (skill) return skill
  }
  return null
}

// Which of MARKS the first prompt the user (or the hub) sent runs: work,
// review, test, or null. Meta entries and tool results are user entries
// too, so they're skipped.
function sessionSkill(transcript: unknown): Skill | null {
  if (!truthy(transcript)) return null
  if (typeof transcript !== 'string') throw new TypeError('transcript_path is not a string')
  for (const entry of entries(transcript)) {
    if (get(entry, 'type') !== 'user' || truthy(get(entry, 'isMeta'))) continue
    const texts = blocks(entry)
      .filter(b => get(b, 'type') === 'text')
      .map(b => (Object.hasOwn(b, 'text') ? b.text : ''))
    if (texts.length) return skillOf(texts[0])
  }
  return null
}

// Whether a call's result came back as an error: the tracker refused it, or
// the user rejected it. A move that failed doesn't use up the one move.
function failed(transcript: unknown, toolUseId: unknown): boolean {
  if (!truthy(toolUseId) || !truthy(transcript) || typeof transcript !== 'string') return false
  for (const entry of entries(transcript)) {
    for (const b of blocks(entry)) {
      if (get(b, 'type') === 'tool_result' && get(b, 'tool_use_id') === toolUseId) return truthy(get(b, 'is_error'))
    }
  }
  return false
}

// The fields an editJiraIssue call sets, whichever shape it takes:
// {fields: {...}}, {update: {...}} or the fields at the top level.
function setFields(args: Args): Set<string> {
  const keys = new Set<string>()
  for (const [k, v0] of Object.entries(args)) {
    if (NOT_FIELDS.has(k)) continue
    if (FIELD_GROUPS.has(k)) {
      const v = parsed(v0)
      if (isDict(v)) {
        for (const key of Object.keys(v)) keys.add(key)
        continue
      }
      if (!truthy(v)) continue
    }
    keys.add(k)
  }
  return keys
}

// Sorted as Python sorts strings, by code point.
const sorted = (keys: Iterable<string>): string[] =>
  [...keys].sort((a, b) => {
    const x = Array.from(a)
    const y = Array.from(b)
    for (let i = 0; i < Math.min(x.length, y.length); i++) {
      const d = (x[i].codePointAt(0) ?? 0) - (y[i].codePointAt(0) ?? 0)
      if (d) return d
    }
    return x.length - y.length
  })

export const stateDir = (): string => joinPath(dir('run'), 'ticket-guard')

function stateFile(session: string, what: string): string {
  const folder = stateDir()
  mkdirSync(folder, { recursive: true })
  const tail = what === 'moves' ? '' : `.${what}`
  return joinPath(folder, `${session.replace(/[^A-Za-z0-9_.-]/gu, '_')}${tail}.json`)
}

const issueOf = (args: Args): unknown => or(get(args, 'issueIdOrKey'), get(args, 'issueKey'))

// Node has no flock, so a lock folder beside the claim file stands in:
// mkdir either makes it or finds it there in one step.
// One left by a hook that died is taken over once it's this old, and a
// claim that can't get the lock in time fails, which lets the call through
// as any other error does.
const LOCK_STALE_MS = 10_000
const LOCK_TIMEOUT_MS = 5_000

function withLock<T>(path: string, fn: () => T): T {
  const lock = `${path}.lock`
  const started = Date.now()
  const nap = new Int32Array(new SharedArrayBuffer(4))
  for (;;) {
    try {
      mkdirSync(lock, { mode: 0o700 })
      break
    } catch (e) {
      if (codeOf(e) !== 'EEXIST') throw e
    }
    try {
      if (Date.now() - statSync(lock).mtimeMs > LOCK_STALE_MS) {
        LOG.warn('stale lock removed', { path: lock })
        rmdirSync(lock)
        continue
      }
    } catch (e) {
      // Let go meanwhile: the next try takes it.
      if (codeOf(e) !== 'ENOENT') throw e
      continue
    }
    if (Date.now() - started > LOCK_TIMEOUT_MS) throw new Error(`${lock} is held`)
    Atomics.wait(nap, 0, 0, 10)
  }
  try {
    return fn()
  } finally {
    try {
      rmdirSync(lock)
    } catch (e) {
      LOG.warn('lock not removed', { path: lock, err: e })
    }
  }
}

function codeOf(e: unknown): unknown {
  return typeof e === 'object' && e !== null && 'code' in e ? e.code : undefined
}

// Takes the session's one `what` (moves) for this call, keeping `record`
// about it. Returns the earlier one that still holds, or null when this call
// got it. One whose call failed doesn't use it up. Locked, so two calls sent
// in one turn can't both read "none yet".
function claimOnce(event: Record<string, unknown>, what: string, record: Claim): Claim | null {
  const session = get(event, 'session_id')
  if (typeof session !== 'string' || !session) throw new Error('no session_id')
  const transcript = get(event, 'transcript_path')
  const path = stateFile(session, what)
  return withLock(path, () => {
    const fd = openSync(path, constants.O_RDWR | constants.O_CREAT, 0o600)
    try {
      const text = readFileSync(fd, 'utf8')
      const claims: unknown = text.trim() ? JSON.parse(text) : []
      if (!Array.isArray(claims)) throw new TypeError('claims are not a list')
      const done = claims.filter(c => {
        if (!isDict(c)) throw new TypeError('a claim is not an object')
        return !failed(transcript, get(c, 'toolUseId'))
      })
      if (done.length) return done[0] as Claim
      claims.push({ ...record, toolUseId: get(event, 'tool_use_id') ?? null, at: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z') })
      ftruncateSync(fd, 0)
      writeSync(fd, JSON.stringify(claims), 0)
      return null
    } finally {
      closeSync(fd)
    }
  })
}

const msSince = (started: number): number => Math.round(performance.now() - started)

function checkMove(event: Record<string, unknown>, args: Args, started: number): string | null {
  const issue = issueOf(args)
  const move = parsed(get(args, 'transition'))
  const transition = or(isDict(move) ? get(move, 'id') : move, get(args, 'transitionId'), get(args, 'transitionName'))
  const named = [...MOVE_ARGS].some(k => get(args, k) !== undefined && get(args, k) !== null)
  const rest = Object.fromEntries(Object.entries(args).filter(([k]) => !MOVE_ARGS.has(k)))
  const others = sorted([...setFields(rest)].filter(k => k !== 'assignee'))
  // A move can carry a comment (update.comment): that's a comment, which
  // only the hub posts, once the user approves it.
  if (others.includes('comment')) {
    LOG.info('comment in a move denied', { id: issue, ms: msSince(started) })
    return commentReason('ticket-work')
  }
  // A call that names no transition moves nothing: what it sets (a sprint,
  // the backlog) is an edit, and held to an edit's rule.
  if (!named) {
    if (others.length) {
      LOG.info('edit as a move denied', { id: issue, fields: others, ms: msSince(started) })
      return editReason(others)
    }
    return null
  }
  // The one move may fill the fields its transition requires (the skill
  // asks the user for them first, references/jira.md); it's still the one
  // move, however its transition is spelled.
  const before = claimOnce(event, 'moves', { id: issue ?? null, transition: transition ?? null, fields: others })
  const ms = msSince(started)
  if (before) {
    LOG.info('move denied', { id: issue, transition, before: get(before, 'id'), ms })
    return MOVE_REASON
  }
  LOG.info('move allowed', { id: issue, transition, fields: others, ms })
  return null
}

function checkEdit(args: Args, started: number): string | null {
  const issue = issueOf(args)
  const others = sorted([...setFields(args)].filter(k => k !== 'assignee'))
  const ms = msSince(started)
  if (others.length) {
    LOG.info('edit denied', { id: issue, fields: others, ms })
    return editReason(others)
  }
  LOG.info('edit allowed', { id: issue, ms })
  return null
}

// The reason to deny the call, or null to let it through.
export function check(event: Record<string, unknown>, started: number): string | null {
  const tool = get(event, 'tool_name')
  const input = get(event, 'tool_input')
  if (typeof tool !== 'string' || !isDict(input)) throw new TypeError('tool_name or tool_input missing')
  const [name, args] = unwrap(tool, input)
  if (name !== MOVE && name !== EDIT && !COMMENTS.has(name)) return null
  const skill = sessionSkill(get(event, 'transcript_path'))
  if (!skill) {
    LOG.debug('not a ticket session', { tool })
    return null
  }
  const issue = issueOf(args)
  if (COMMENTS.has(name) && truthy(get(args, 'commentId'))) {
    LOG.info('comment edit denied', { id: issue, skill, comment: get(args, 'commentId') })
    return commentEditReason(SKILLS[skill])
  }
  if (COMMENTS.has(name)) {
    LOG.info('comment denied', { id: issue, skill })
    return skill === 'review' ? REVIEW_COMMENT_REASON : commentReason(SKILLS[skill])
  }
  if (skill === 'work') return name === MOVE ? checkMove(event, args, started) : checkEdit(args, started)
  LOG.info('change denied', { id: issue, skill, tool: name })
  return readOnlyReason(skill)
}

// The hook's whole run: the event on stdin, a denial on stdout or nothing.
export function main(input: () => string): string | null {
  const started = performance.now()
  try {
    const event: unknown = JSON.parse(input())
    if (!isDict(event)) throw new TypeError('hook input is not an object')
    return check(event, started)
  } catch (e) {
    LOG.warn('check failed', { err: e, ms: msSince(started) })
    return null
  }
}

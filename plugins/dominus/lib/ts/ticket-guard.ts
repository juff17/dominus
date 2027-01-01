import { readFileSync } from 'node:fs'
import { logger } from './log.ts'

const LOG = logger('ticket_guard')

const Role = { Work: 'work', Review: 'review', Test: 'test', Ticket: 'ticket' } as const
type Role = (typeof Role)[keyof typeof Role]
type Args = Record<string, unknown>

const MARKED = new Map<string, Role>([
  ['work', Role.Work],
  ['review', Role.Ticket],
])
const MARKS = new Map<string, Role>([
  ['/dominus:ticket-work', Role.Work],
  ['/dominus:check', Role.Ticket],
  ['/dominus:review', Role.Review],
  ['/dominus:test', Role.Test],
])
const MOVE = 'transitionJiraIssue'
const EDIT = 'editJiraIssue'
const COMMAND_NAME = /<command-name>\s*(\S+?)\s*<\/command-name>/
const LABEL_LINE = /^My [a-z]+:$/
const FACT_TICKET = /^Ticket: \S+ \([a-z]+\)$/
const HUB_LINE = /^From the hub:/
const FACT_ROLE = /^Role: (worker|reviewer)$/
const FACT_ROLES = new Map<string, Role>([
  ['worker', Role.Work],
  ['reviewer', Role.Ticket],
])
const HANDED_LINK = /^https?:\/\/\S+(?:\s--[a-z-]+)*\s*$/
const MODE_FLAG = /\s--(fix|feedback)\s*$/
const COMMENTS = new Set(['addCommentToJiraIssue', 'addOrEditJiraIssueComment'])
const NOT_FIELDS = new Set([
  'cloudId', 'issueIdOrKey', 'issueKey', 'issueId', 'contentFormat', 'responseContentFormat', 'notifyUsers',
  'returnIssue', 'expand', 'actionSource',
])
const FIELD_GROUPS = new Set(['fields', 'update', 'additional_fields'])
const EXECUTE = new Set(['executeWrite', 'executeDestructive'])
const INNER_NAME = ['toolName', 'tool_name', 'tool', 'name']
const INNER_ARGS = ['inputs', 'arguments', 'args', 'input', 'toolInput', 'params', 'parameters']

const MOVE_REASON =
  "Dominus moves the ticket to its started column itself when it starts the worker, and people move it on after review, so a ticket session leaves the ticket's status as it is. If the user wants it moved, tell them to move it on the ticket board or in the tracker."
const READ_ONLY_REASON =
  "This ticket session only reads the ticket: it never edits it. If the user wants it changed, tell them to change it in the tracker."
const REVIEW_COMMENT_REASON =
  "The reviewer doesn't comment on the ticket: findings go to the PR through approvals, or into the report."
const COMMENT_REASON =
  'A ticket session never posts to the ticket itself: propose the comment with the dominus MCP tool propose_jira, and the hub posts exactly the text the user approves.'
const COMMENT_EDIT_REASON =
  'A ticket session never edits a comment already on the ticket. If the user wants one changed, tell them to change it in the tracker.'
const editReason = (fields: string[]): string =>
  `The worker only sets the assignee, and this edit also sets ${fields.join(', ')}. Leave the ticket's ` +
  'other fields as they are. If the user wants them changed, tell them to change them in the tracker.'

const isDict = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const get = (d: Record<string, unknown>, key: string): unknown => (Object.hasOwn(d, key) ? d[key] : undefined)

function truthy(v: unknown): boolean {
  if (v === null || v === undefined || v === false || v === 0 || v === '') return false
  if (Array.isArray(v)) return v.length > 0
  if (typeof v === 'object') return Object.keys(v).length > 0
  return true
}

const or = (...values: unknown[]): unknown => values.find(truthy) ?? values.at(-1)

const kindOf = (err: unknown): string => (err instanceof Error ? err.name : String(err))

function parsed(value: unknown): unknown {
  if (typeof value !== 'string') return value
  try {
    return JSON.parse(value)
  } catch (err) {
    LOG.debug('argument kept as text', { err: kindOf(err) })
    return value
  }
}

const lastPart = (name: string): string => name.slice(name.lastIndexOf('__') < 0 ? 0 : name.lastIndexOf('__') + 2)

const isWrite = (name: string): boolean => name === MOVE || name === EDIT || COMMENTS.has(name)

function unwrap(tool: string, args: Args): [string, Args[]] {
  const name = lastPart(tool)
  if (!EXECUTE.has(name)) return [name, [args]]
  const named = INNER_NAME.map(k => get(args, k)).filter(v => typeof v === 'string').map(lastPart)
  const inner = named.find(isWrite) ?? named[0] ?? ''
  return [inner, INNER_ARGS.map(k => parsed(get(args, k))).filter(isDict)]
}

function entries(path: string): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = []
  for (const line of readFileSync(path, 'utf8').split(/\r\n|\r|\n/)) {
    let entry: unknown
    try {
      entry = JSON.parse(line)
    } catch (err) {
      LOG.debug('transcript line skipped', { path, err: kindOf(err) })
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

function splitlines(text: string): string[] {
  const lines = text.split(/\r\n|[\n\r\v\f\x1c\x1d\x1e\x85\u2028\u2029]/)
  if (lines.at(-1) === '') lines.pop()
  return lines
}

function hubHandoff(lines: string[]): Role | null {
  const hasTicket = lines.some(l => FACT_TICKET.test(l.trim()))
  if (!hasTicket && !HANDED_LINK.test(lines[0] ?? '')) return null
  const named = lines.map(l => FACT_ROLE.exec(l.trim())?.[1]).find(Boolean)
  if (named) return FACT_ROLES.get(named) ?? null
  if (!hasTicket || !lines.some(l => HUB_LINE.test(l))) return null
  return MODE_FLAG.test(lines[0] ?? '') ? Role.Ticket : Role.Work
}

function roleOf(text: unknown): Role | null {
  if (typeof text !== 'string') throw new TypeError('prompt text is not a string')
  const typed = COMMAND_NAME.exec(text)
  const lines = splitlines(text.trimStart())
  if (typed) return MARKS.get(typed[1]) ?? hubHandoff(lines)
  const starts = [...lines.slice(0, 1), ...lines.slice(0, -1).flatMap((line, i) => (LABEL_LINE.test(line) ? [lines[i + 1]] : []))]
  for (const line of starts) {
    const first = line.trim().split(/\s+/)[0]
    const role = first ? MARKS.get(first) : undefined
    if (role) return role
  }
  return hubHandoff(lines)
}

type ReadEntries = (path: string) => Record<string, unknown>[]

function transcriptRole(transcript: unknown, read: ReadEntries): Role | null {
  if (!truthy(transcript)) return null
  if (typeof transcript !== 'string') throw new TypeError('transcript_path is not a string')
  for (const entry of read(transcript)) {
    if (get(entry, 'type') !== 'user' || truthy(get(entry, 'isMeta'))) continue
    const texts = blocks(entry)
      .filter(b => get(b, 'type') === 'text')
      .map(b => (Object.hasOwn(b, 'text') ? b.text : ''))
    if (texts.length) return roleOf(texts[0])
  }
  return null
}

function sessionRole(event: Record<string, unknown>, env: NodeJS.ProcessEnv, read: ReadEntries): Role | null {
  const marked = MARKED.get(env.DOMINUS_TICKET_ROLE ?? '')
  if (marked) return marked
  return transcriptRole(get(event, 'transcript_path'), read)
}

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

const issueOf = (sets: readonly Args[]): unknown => or(...sets.flatMap(args => [get(args, 'issueIdOrKey'), get(args, 'issueKey')]))
const allFields = (sets: readonly Args[]): string[] => sorted(new Set(sets.flatMap(args => [...setFields(args)])))

const msSince = (started: number): number => Math.round(performance.now() - started)

function checkEdit(sets: readonly Args[], role: Role, started: number): string | null {
  const issue = issueOf(sets)
  const others = allFields(sets).filter(k => k !== 'assignee')
  const ms = msSince(started)
  if (role !== Role.Work) {
    LOG.info('edit denied', { id: issue, role, ms })
    return READ_ONLY_REASON
  }
  if (others.length) {
    LOG.info('edit denied', { id: issue, role, fields: others, ms })
    return editReason(others)
  }
  LOG.info('edit allowed', { id: issue, role, ms })
  return null
}

function check(event: Record<string, unknown>, started: number, env: NodeJS.ProcessEnv, read: ReadEntries): string | null {
  const tool = get(event, 'tool_name')
  const input = get(event, 'tool_input')
  if (typeof tool !== 'string' || !isDict(input)) throw new TypeError('tool_name or tool_input missing')
  const [name, sets] = unwrap(tool, input)
  if (!isWrite(name)) return null
  const role = sessionRole(event, env, read)
  if (!role) {
    LOG.debug('not a ticket session', { tool })
    return null
  }
  const issue = issueOf(sets)
  const comment = sets.map(args => get(args, 'commentId')).find(truthy)
  if (COMMENTS.has(name) && comment !== undefined) {
    LOG.info('comment edit denied', { id: issue, role, comment })
    return COMMENT_EDIT_REASON
  }
  if (COMMENTS.has(name)) {
    LOG.info('comment denied', { id: issue, role })
    return role === Role.Review ? REVIEW_COMMENT_REASON : COMMENT_REASON
  }
  if (name === MOVE) {
    if (allFields(sets).includes('comment')) {
      LOG.info('comment in a move denied', { id: issue, role, ms: msSince(started) })
      return COMMENT_REASON
    }
    LOG.info('move denied', { id: issue, role, ms: msSince(started) })
    return MOVE_REASON
  }
  return checkEdit(sets, role, started)
}

export function main(input: () => string, env: NodeJS.ProcessEnv = process.env, read: ReadEntries = entries): string | null {
  const started = performance.now()
  try {
    const event: unknown = JSON.parse(input())
    if (!isDict(event)) throw new TypeError('hook input is not an object')
    return check(event, started, env, read)
  } catch (e) {
    LOG.warn('check failed', { err: e, ms: msSince(started) })
    return null
  }
}

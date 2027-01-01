import { time as isoTime } from '../core/coerce.ts'
import { type JsonRecord, isRecord, num, str } from '../core/json.ts'
import { load as settings } from '../settings/settings.ts'
import { firstLine } from './text.ts'

type Said = { text: string; at: number }
export type ToolInput = Record<string, unknown>
export type ToolCall = { id: string; name: string; input: ToolInput; at: number }
export type MonitorEvent = { line: string; tag: string; at: number }
export type Ended = { reason: string; at: number }
type Armed = { description: string; command: string; at: number }
export type TranscriptMonitor = Armed & { task: string; runningAt: number; events: MonitorEvent[]; ended: Ended | null }
export type Names = { custom: string; agent: string; ai: string; auto: string; prev: string }

export const Turn = { Closed: 'closed', Open: 'open', Lost: 'lost' } as const
export type Turn = (typeof Turn)[keyof typeof Turn]

export type Transcript = {
  prompt: Said | null
  startPrompt: Said | null
  reply: Said | null
  recap: Said | null
  tools: ToolCall[]
  turnEndAt: number
  turn: { is: Turn; at: number }
  own: { isOver: boolean; at: number }
  ctx: number
  baseCtx: number
  model: string
  branch: string
  monitors: Record<string, TranscriptMonitor>
  armed: Record<string, Armed>
  paused: Record<string, number>
  queued: string[]
  names: Names
}

export type Notification = { id: string; ids: string[]; summary: string; lines: string[] }

export function emptyTranscript(): Transcript {
  return {
    prompt: null,
    startPrompt: null,
    reply: null,
    recap: null,
    tools: [],
    turnEndAt: 0,
    turn: { is: Turn.Closed, at: 0 },
    own: { isOver: false, at: 0 },
    ctx: 0,
    baseCtx: 0,
    model: '',
    branch: '',
    monitors: Object.create(null),
    armed: Object.create(null),
    paused: Object.create(null),
    queued: [],
    names: { custom: '', agent: '', ai: '', auto: '', prev: '' },
  }
}

const time = (e: JsonRecord): number => isoTime(e.timestamp)
const textBlocks = (content: unknown[]): string[] =>
  content.flatMap((b: unknown) => (isRecord(b) && b.type === 'text' && typeof b.text === 'string' ? [b.text] : []))
const HTML: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', '#39': "'" }
const unescapeHtml = (s: string): string => s.replace(/&(lt|gt|amp|quot|#39);/g, (_, n: string) => HTML[n])

const PASTED = /\n{0,2}<pasted_content id="([^"]+)">\n([\s\S]*?)\n<\/pasted_content id="\1">\n{0,2}/g
export const withoutPasteTags = (text: string): string => (text.includes('</pasted_content id="') ? text.replace(PASTED, (_, _id: string, pasted: string) => pasted) : text)

const COMMAND = /^\s*<command-(?:name|message)>/
const ARGS = ['<command-args>', '</command-args>']
export const isCommand = (content: unknown): boolean => typeof content === 'string' && COMMAND.test(content) && content.includes('<command-name>')

function argsOf(command: string): string {
  const [from, to] = [command.indexOf(ARGS[0]), command.lastIndexOf(ARGS[1])]
  return from < 0 || to < from ? '' : withoutPasteTags(command.slice(from + ARGS[0].length, to))
}

export function typedText(content: unknown): string | null {
  if (Array.isArray(content)) {
    for (const text of textBlocks(content)) {
      const said = typedText(text)
      if (said !== null) return said
    }
    return null
  }
  if (typeof content !== 'string') return null
  const command = isCommand(content) ? content.match(/<command-name>([^<]*)<\/command-name>/) : null
  if (command) return `${command[1]} ${argsOf(content)}`.trim()
  if (WRAPPER.test(content) || content.startsWith('[Request interrupted')) return null
  return withoutPasteTags(content)
}

const WRAPPER = /^<(task-notification|agent-message|cross-session-message|system-reminder|local-command-[\w-]+|command-[\w-]+|bash-[\w-]+|user-[\w-]+|tool-use-[\w-]+|ide_[\w-]+|user-prompt-submit-hook)\b/

export function parseNotification(text: string): Notification | null {
  const ids = [...text.matchAll(/<task-id>([^<]+)<\/task-id>/g)].map(m => m[1])
  const id = ids[0]
  if (!id) return null
  const summary = unescapeHtml(text.match(/<summary>([\s\S]*?)<\/summary>/)?.[1] ?? '')
  const event = text.match(/<event>([\s\S]*?)<\/event>/)?.[1]
  const lines = event === undefined ? [] : unescapeHtml(event).split('\n').map(l => l.trim()).filter(Boolean)
  return { id, ids, summary, lines }
}

export type AgentEnd = { call: string; status: string; isPause: boolean }

const CALL_ID = /<tool-use-id>([^<]+)<\/tool-use-id>/
const STATUS = /<status>(\w+)<\/status>/
const PAUSED = /^Agent "[\s\S]*" is waiting on its own background work\.?$/

export function agentEnd(text: string): AgentEnd | null {
  const call = CALL_ID.exec(text)?.[1]
  if (!call) return null
  const status = STATUS.exec(text)?.[1] ?? ''
  return { call, status, isPause: status === 'completed' && PAUSED.test(parseNotification(text)?.summary.trim() ?? '') }
}

const CRASHED = /\bexit code [1-9]|\bOOM|\brestarted \(\d+ total\)|BackOff\b|\b(?:[A-Z]\w*)?Error\b|\bErr[A-Z]\w*/

export function eventTag(line: string): string {
  const tag = line.match(/^\[([a-z-]+)\]/i)?.[1]?.toLowerCase() ?? ''
  return tag === 'status' && CRASHED.test(line) ? 'crash' : tag
}

function addNotification(t: Transcript, text: string, at: number, queued = false): void {
  const raw = text.trim()
  if (queued) {
    t.queued.push(raw)
    if (t.queued.length > 50) t.queued.shift()
  } else {
    const i = t.queued.indexOf(raw)
    if (i >= 0) {
      t.queued.splice(i, 1)
      return
    }
  }
  if (!queued) t.turn = { is: Turn.Open, at }
  const end = agentEnd(raw)
  if (end?.isPause) t.paused[end.call] = at
  else if (end) delete t.paused[end.call]
  const n = parseNotification(text)
  if (!n) return
  if (!n.summary.startsWith('Monitor event')) {
    const last = t.monitors[n.id]
    if (last) addEvents(last, n.lines, at)
    for (const id of n.ids) {
      const m = t.monitors[id]
      if (m) m.ended ??= { reason: firstLine(n.summary) || 'ended', at }
    }
    return
  }
  const m = t.monitors[n.id]
  if (m) addEvents(m, n.lines, at)
}

function addEvents(m: TranscriptMonitor, lines: readonly string[], at: number): void {
  for (const line of lines) {
    if (line.startsWith('[Monitor expired')) {
      m.ended = { reason: 'expired', at }
      continue
    }
    m.events.push({ line, tag: eventTag(line), at })
    while (m.events.length > settings()['hub.maxEvents']) m.events.shift()
  }
}

const NAMES: Record<string, [keyof Names, string]> = {
  'custom-title': ['custom', 'customTitle'],
  'agent-name': ['agent', 'agentName'],
  'ai-title': ['ai', 'aiTitle'],
}

function addName(t: Transcript, e: JsonRecord): void {
  if (typeof e.type !== 'string' || !Object.hasOwn(NAMES, e.type)) return
  const [which, field] = NAMES[e.type]
  const name = str(e[field])
  const n = t.names
  if (!name || (which !== 'custom' && name === n.auto)) return
  if (which === 'ai') {
    if (name !== n.ai) {
      n.prev = n.ai
      n.ai = name
    }
    return
  }
  if (which === 'agent' && name === n.ai && n.prev) {
    n.auto = name
    n.ai = n.prev
    return
  }
  n[which] = name
}

function addToolUse(t: Transcript, b: JsonRecord, at: number): void {
  const input = isRecord(b.input) ? b.input : {}
  const id = str(b.id)
  t.tools = [...t.tools.filter(c => c.id !== id), { id, name: str(b.name), input, at }]
  if (b.name === 'Monitor') t.armed[id] = { description: str(input.description), command: str(input.command), at }
  if (b.name === 'TaskStop') {
    const m = t.monitors[str(input.task_id ?? input.shell_id)]
    if (m) m.ended = { reason: 'stopped', at }
  }
}

function addAssistant(t: Transcript, msg: JsonRecord, at: number, apiError = false): void {
  if (typeof msg.model === 'string' && msg.model && msg.model !== '<synthetic>') t.model = msg.model
  const u = msg.usage
  if (isRecord(u)) {
    t.ctx = num(u.input_tokens) + num(u.cache_creation_input_tokens) + num(u.cache_read_input_tokens)
    t.baseCtx ||= t.ctx
  }
  const blocks: unknown[] = Array.isArray(msg.content) ? msg.content : []
  for (const b of blocks) {
    if (!isRecord(b)) continue
    if (b.type === 'text' && typeof b.text === 'string' && b.text.trim()) t.reply = { text: b.text, at }
    if (b.type === 'tool_use') addToolUse(t, b, at)
  }
  if (msg.stop_reason === 'end_turn' || apiError) t.turnEndAt = at
}

function addToolResult(t: Transcript, b: JsonRecord, at: number): void {
  const id = str(b.tool_use_id)
  t.tools = t.tools.filter(c => c.id !== id)
  const armed = t.armed[id]
  if (!armed) return
  delete t.armed[id]
  if (b.is_error === true) return
  const c = b.content
  const text = typeof c === 'string' ? c : Array.isArray(c) ? c.map((x: unknown) => (isRecord(x) ? str(x.text) : '')).join('') : ''
  const task = text.match(/^\s*Monitor started\b[^\n]*?\btask (\w+)/)?.[1]
  if (!task) return
  for (const [k, m] of Object.entries(t.monitors)) if (m.ended && at - m.ended.at > ENDED_KEPT_MS && m.description !== armed.description) delete t.monitors[k]
  t.monitors[task] = { task, ...armed, runningAt: at, events: [], ended: null }
  dropUnshownRuns(t, armed.description)
}

export function runsOf(t: Transcript, description: string): TranscriptMonitor[] {
  return Object.values(t.monitors)
    .filter(m => m.description === description)
    .sort((a, b) => a.at - b.at)
}

function dropUnshownRuns(t: Transcript, description: string): void {
  let kept = 0
  for (const m of runsOf(t, description).reverse()) {
    if (kept >= settings()['hub.maxEvents'] && m.ended) delete t.monitors[m.task]
    else kept += m.events.length
  }
}

const ENDED_KEPT_MS = 2 * 3600_000
const RECAP_HINT = /\(turn off recaps in \/config\)$/

function addUser(t: Transcript, content: unknown, at: number): void {
  if (typeof content === 'string' && content.startsWith('<task-notification>')) {
    addNotification(t, content, at)
    return
  }
  if (Array.isArray(content)) {
    const results = content.filter((b: unknown): b is JsonRecord => isRecord(b) && b.type === 'tool_result')
    for (const b of results) addToolResult(t, b, at)
    if (results.length) return
  }
  const prompt = typedText(content)
  if (prompt !== null) {
    t.prompt = { text: prompt, at }
    t.startPrompt ??= t.prompt
  }
  const interrupted = (typeof content === 'string' ? [content] : Array.isArray(content) ? textBlocks(content) : []).some(s => s.startsWith('[Request interrupted'))
  if (prompt !== null || interrupted) t.tools = []
  if (interrupted) {
    t.turn = { is: Turn.Closed, at }
    t.own = { isOver: true, at }
  }
  else if (prompt !== null && !isCommand(content)) t.turn = { is: Turn.Open, at }
}

const ASKS_NOTHING = /^\s*<(?:command|local-command|bash)-/

function startsTurn(entry: JsonRecord, content: unknown): boolean {
  if (entry.queueTranscriptOnly === true || entry.isCompactSummary || entry.isVisibleInTranscriptOnly) return false
  const text = typeof content === 'string' ? content : Array.isArray(content) ? (textBlocks(content)[0] ?? '') : ''
  return !ASKS_NOTHING.test(text)
}

const LOST = 'connection_failed'

function addTurn(t: Transcript, entry: JsonRecord, msg: JsonRecord, at: number): void {
  if (entry.isApiErrorMessage === true) {
    const isLost = entry.apiError === LOST
    t.turn = { is: isLost ? Turn.Lost : Turn.Closed, at }
    if (!isLost) t.own = { isOver: true, at }
  }
  else if (msg.model === '<synthetic>' || typeof msg.stop_reason !== 'string') return
  else t.turn = { is: msg.stop_reason === 'tool_use' ? Turn.Open : Turn.Closed, at }
}

function addCompaction(t: Transcript, meta: unknown): void {
  const kept = isRecord(meta) ? num(meta.postTokens) : 0
  if (!kept) return
  const estimate = t.baseCtx + kept
  t.ctx = estimate < t.ctx ? estimate : kept
}

export function addEntry(t: Transcript, entry: unknown): void {
  if (!isRecord(entry)) return
  const at = time(entry)
  addName(t, entry)
  if (typeof entry.gitBranch === 'string' && entry.gitBranch) t.branch = entry.gitBranch
  if (entry.type === 'queue-operation') {
    const queued = entry.content
    if (entry.operation === 'enqueue' && typeof queued === 'string' && queued.startsWith('<task-notification>')) addNotification(t, queued, at, true)
    return
  }
  if (entry.type === 'system' && entry.subtype === 'away_summary') {
    const recap = str(entry.content).trim().replace(RECAP_HINT, '').trim()
    if (recap) t.recap = { text: recap, at }
    return
  }
  if (entry.type === 'system' && entry.subtype === 'turn_duration') {
    t.own = { isOver: true, at }
    return
  }
  if (entry.type === 'system' && entry.subtype === 'compact_boundary') {
    addCompaction(t, entry.compactMetadata)
    return
  }
  const msg = entry.message
  if (!isRecord(msg)) return
  if (t.own.isOver && (entry.type === 'assistant' || (entry.type === 'user' && startsTurn(entry, msg.content)))) t.own = { isOver: false, at }
  if (entry.type === 'assistant') {
    addAssistant(t, msg, at, entry.isApiErrorMessage === true)
    addTurn(t, entry, msg, at)
  }
  else if (entry.type === 'user' && !entry.isMeta && !entry.isCompactSummary && !entry.isVisibleInTranscriptOnly) addUser(t, msg.content, at)
}

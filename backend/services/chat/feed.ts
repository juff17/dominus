import { randomBytes } from 'node:crypto'
import { closeSync, existsSync, openSync, readSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { type Agent, toolParts } from '../../agents/classify.ts'
import type { HookedId } from '../../agents/coders/coder.ts'
import { entriesOf, findTranscript } from '../../agents/tail.ts'
import { parseNotification, typedText } from '../../agents/transcript.ts'
import { list, time } from '../../core/coerce.ts'
import { withoutImagesLine } from '../../core/images.ts'
import { type JsonRecord, isRecord, maybeNum, rec, records, str } from '../../core/json.ts'
import { errorMessage, logger, warnOnce } from '../../core/log.ts'
import { CLAUDE_DIR } from '../../core/paths.ts'
import { plainScreen } from '../../agents/screen.ts'
import { t } from '../../core/text.ts'
import { type ChatItem, ItemKind, type Question, type Subagent, SubagentState, type Task, ToolState } from './items.ts'
import { type End, type Subagents, readSubagents, reportIn, subagentOf } from './subagents.ts'
import { TASK_TOOLS, type Tasks, applyTasks, taskList } from './tasks.ts'

const log = logger('chat')

const MOST_READ = 64 * 1024 * 1024
const CHUNK = 4 * 1024 * 1024
const MOST_KEPT = 12
const KEEP_CHARS = 1500
const NOTE_CHARS = 48
const PAGE = 80
const WANTED = /"type":\s*"(?:user|assistant|system|attachment|queue-operation|permission-mode|call-started|USER_INPUT|PLANNER_RESPONSE)"|"source":\s*"MODEL"/

export type ToolItem = Extract<ChatItem, { kind: 'tool' }>
type Item = ChatItem & { rev: number }
type TaskCall = { tool: string; input: JsonRecord }
export type Feed = { path: string; isSub: boolean; tasks: Tasks; taskCalls: Map<string, TaskCall>; subs: Subagents; agentCalls: Map<string, number>; agentEnds: Map<string, End>; run: string; file: string; offset: number; rest: Buffer; rev: number; items: Item[]; tools: Map<string, number>; started: Map<string, ToolItem>; queued: string[]; mode: string; problem: string }

const emptyFeed = (path: string, isSub: boolean, file = ''): Feed => ({ path, isSub, tasks: new Map(), taskCalls: new Map(), subs: new Map(), agentCalls: new Map(), agentEnds: new Map(), run: randomBytes(6).toString('hex'), file, offset: 0, rest: Buffer.alloc(0), rev: 0, items: [], tools: new Map(), started: new Map(), queued: [], mode: '', problem: '' })

const middleCut = (s: string): string => (s.length <= KEEP_CHARS * 2 ? s : Buffer.from(`${s.slice(0, KEEP_CHARS)}\n…\n${s.slice(-KEEP_CHARS)}`).toString())
const short = (s: string, most = NOTE_CHARS): string => (s.length > most ? `${s.slice(0, most - 1)}…` : s)

type Unnumbered<T> = T extends ChatItem ? Omit<T, 'n'> : never
type Part = Unnumbered<ChatItem>

function push(f: Feed, item: Part): number {
  const n = f.items.length
  f.items.push({ ...item, n, rev: ++f.rev })
  return n
}

const notice = (f: Feed, at: number, text: string, isBad = false): void => {
  if (text) push(f, { kind: ItemKind.Notice, at, text, isBad })
}

const COMMAND = /^(\/[\w:.-]+)(?:\s+([\s\S]*))?$/
const TAGGED = /^<(local-command-stdout|local-command-stderr|bash-stdout|bash-stderr)>([\s\S]*?)<\/\1>/
const CALL_ID = /<tool-use-id>([^<]+)<\/tool-use-id>/
const STATUS = /<status>(\w+)<\/status>/
const BASH = /^<bash-input>([\s\S]*?)<\/bash-input>/

function you(f: Feed, at: number, text: string, images: number, isCommand = false): void {
  const sent = withoutImagesLine(text)
  const command = isCommand ? COMMAND.exec(sent.text) : null
  if (!text && !images) return
  push(f, { kind: ItemKind.You, at, text: command ? (command[2] ?? '') : sent.text, command: command?.[1] ?? '', images: images || sent.images })
}

function hearText(f: Feed, at: number, text: string, images = 0): void {
  const said = text.trim()
  if (said.startsWith('<task-notification>')) {
    notice(f, at, parseNotification(said)?.summary ?? '')
    const call = CALL_ID.exec(said)?.[1]
    if (call) f.agentEnds.set(call, { status: STATUS.exec(said)?.[1] ?? '', at })
    return
  }
  const shell = BASH.exec(said)
  if (shell) {
    you(f, at, `! ${shell[1]}`, 0)
    return
  }
  const printed = TAGGED.exec(said)
  if (printed) {
    notice(f, at, middleCut(plainScreen(printed[2]).trim()), printed[1].endsWith('stderr'))
    return
  }
  if (said.startsWith('[Request interrupted')) {
    notice(f, at, t('chat.interrupted'))
    return
  }
  const typed = typedText(text)
  if (typed !== null) you(f, at, typed.trim(), images, said.includes('<command-name>'))
}

function questionsOf(input: JsonRecord): Question[] {
  return records(input.questions).map(q => ({
    question: str(q.question),
    header: str(q.header),
    isMany: q.multiSelect === true,
    options: records(q.options).map(o => ({ label: str(o.label), description: str(o.description) })),
  }))
}

const startsAgent = (name: string): boolean => name === 'Agent' || name === 'Task'

function wholeInput(name: string, input: JsonRecord): string {
  if (name === 'Bash') return str(input.command)
  if (startsAgent(name)) return str(input.prompt)
  return ''
}

function patchLines(result: JsonRecord): string[] {
  return records(result.structuredPatch).flatMap(h => list(h.lines).filter((l): l is string => typeof l === 'string'))
}

const DENIED = /^The user doesn['’]t want to (?:proceed|take)/

const outputOf = (content: unknown): string => {
  if (typeof content === 'string') return content
  return records(content)
    .map(b => (b.type === 'image' ? t('chat.image') : str(b.text)))
    .filter(Boolean)
    .join('\n')
}

type Shown = { note: string; out: string; add: number; del: number }

function resultOf(name: string, output: string, result: JsonRecord): Shown {
  const plain = plainScreen(output).trim()
  const none = { note: '', out: middleCut(plain), add: 0, del: 0 }
  if (name === 'Edit' || name === 'Write' || name === 'NotebookEdit') {
    const patch = patchLines(result)
    const add = patch.filter(l => l.startsWith('+')).length
    const del = patch.filter(l => l.startsWith('-')).length
    if (patch.length) return { note: '', out: middleCut(patch.join('\n')), add, del }
    const content = str(result.content)
    return content ? { ...none, note: t('chat.lines', { n: content.split('\n').length }), out: middleCut(content) } : none
  }
  if (name === 'Read') {
    const lines = maybeNum(rec(result.file).numLines)
    return { ...none, note: lines === undefined ? '' : t('chat.lines', { n: lines }) }
  }
  if (name === 'Bash') return { ...none, note: short(plain.split('\n').findLast(l => l.trim())?.trim() ?? '') }
  return none
}

function toolOf(at: number, id: string, tool: string, input: JsonRecord, cwd: string): Unnumbered<ToolItem> {
  const { name, arg } = toolParts({ name: tool, input }, cwd)
  const questions = tool === 'AskUserQuestion' ? questionsOf(input) : []
  return { kind: ItemKind.Tool, at, id, name, what: arg, input: middleCut(wholeInput(tool, input)), about: name === 'Bash' ? str(input.description) : '', state: ToolState.Running, note: '', out: '', add: 0, del: 0, questions, answers: [], agent: null }
}

function use(f: Feed, at: number, block: JsonRecord, cwd: string): void {
  const id = str(block.id)
  const name = str(block.name)
  f.started.delete(id)
  const report = reportIn(name, rec(block.input))
  if (report) {
    push(f, { kind: ItemKind.Agent, at, text: report })
    return
  }
  if (TASK_TOOLS.has(name)) {
    f.taskCalls.set(id, { tool: name, input: rec(block.input) })
    return
  }
  const n = push(f, toolOf(at, id, name, rec(block.input), cwd))
  if (id) f.tools.set(id, n)
  if (id && startsAgent(name)) f.agentCalls.set(id, n)
}

function start(f: Feed, at: number, e: JsonRecord, cwd: string): void {
  const id = str(e.toolUseId)
  if (!id || f.tools.has(id) || TASK_TOOLS.has(str(e.name))) return
  f.started.set(id, { ...toolOf(at, id, str(e.name), rec(e.input), cwd), n: 0 })
  f.rev++
}

function finish(f: Feed, block: JsonRecord, result: unknown): void {
  const id = str(block.tool_use_id)
  if (f.started.delete(id)) f.rev++
  const task = f.taskCalls.get(id)
  if (task) {
    f.taskCalls.delete(id)
    if (block.is_error === true) log.debug('task call failed', { path: f.path, id, tool: task.tool })
    else applyTasks(f.tasks, task.tool, task.input, result)
    f.rev++
    return
  }
  const n = f.tools.get(id)
  const was = n === undefined ? undefined : f.items[n]
  if (n === undefined || was?.kind !== ItemKind.Tool) return
  f.tools.delete(id)
  const answers = rec(rec(result).answers)
  const isFailed = block.is_error === true
  const output = outputOf(block.content)
  const shown = isFailed && DENIED.test(output) ? { note: t('chat.denied'), out: '', add: 0, del: 0 } : resultOf(was.name, output, rec(result))
  f.items[n] = {
    ...was,
    ...shown,
    state: isFailed ? ToolState.Failed : ToolState.Done,
    answers: was.questions.map(q => str(answers[q.question])),
    rev: ++f.rev,
  }
}

function closeTools(f: Feed): void {
  for (const n of f.tools.values()) {
    const item = f.items[n]
    if (item.kind === ItemKind.Tool) f.items[n] = { ...item, state: ToolState.Failed, rev: ++f.rev }
  }
  f.tools.clear()
  f.taskCalls.clear()
  f.started.clear()
}

function hearUser(f: Feed, e: JsonRecord, at: number): void {
  const content = rec(e.message).content
  if (typeof content === 'string') {
    if (content.startsWith('[Request interrupted')) closeTools(f)
    hearText(f, at, content)
    return
  }
  const blocks = records(content)
  for (const b of blocks) if (b.type === 'tool_result') finish(f, b, e.toolUseResult)
  const texts = blocks.flatMap(b => (b.type === 'text' ? [str(b.text)] : []))
  if (texts.some(s => s.startsWith('[Request interrupted'))) closeTools(f)
  const images = blocks.filter(b => b.type === 'image').length
  const typed = texts.filter(s => typedText(s) !== null)
  if (typed.length || images) you(f, at, typed.join('\n').trim(), images, typed.some(s => s.includes('<command-name>')))
  else for (const s of texts) hearText(f, at, s)
}

function hearAgent(f: Feed, e: JsonRecord, at: number, cwd: string): void {
  const msg = rec(e.message)
  for (const b of records(msg.content)) {
    if (b.type === 'text' && str(b.text).trim()) {
      if (e.isApiErrorMessage === true) notice(f, at, str(b.text).trim(), true)
      else if (msg.model !== '<synthetic>') push(f, { kind: ItemKind.Agent, at, text: str(b.text).trim() })
    }
    if (b.type === 'tool_use') use(f, at, b, cwd)
  }
}

function hearQueue(f: Feed, e: JsonRecord): void {
  const content = str(e.content)
  if (e.operation === 'enqueue') f.queued.push(content)
  else if (e.operation === 'dequeue' && !content) f.queued.shift()
  else if (content) {
    const i = f.queued.indexOf(content)
    if (i >= 0) f.queued.splice(i, 1)
  } else if (e.operation === 'popAll') f.queued = []
  f.rev++
}

function hearSystem(f: Feed, e: JsonRecord, at: number): void {
  if (e.subtype === 'local_command') hearText(f, at, str(e.content))
  if (e.subtype === 'compact_boundary') notice(f, at, t('chat.compacted'))
}

function sentText(f: Feed, text: string): void {
  const i = f.queued.indexOf(text)
  if (i < 0) return
  f.queued.splice(i, 1)
  f.rev++
}

function hear(f: Feed, e: unknown, cwd: string): void {
  if (!isRecord(e) || (e.isSidechain === true && !f.isSub)) return
  const at = time(e.timestamp)
  if (e.type === 'permission-mode') {
    const mode = str(e.permissionMode)
    if (mode !== f.mode) f.rev++
    f.mode = mode
  } else if (e.type === 'call-started') start(f, at, e, cwd)
  else if (e.type === 'queue-operation') hearQueue(f, e)
  else if (e.type === 'system') hearSystem(f, e, at)
  else if (e.type === 'attachment') {
    const a = rec(e.attachment)
    if (a.type !== 'queued_command' || a.isMeta === true) return
    const text = typeof a.prompt === 'string' ? a.prompt : outputOf(a.prompt)
    sentText(f, text)
    hearText(f, at, text)
  } else if (e.type === 'assistant') hearAgent(f, e, at, cwd)
  else if (e.type === 'user' && e.isMeta !== true && e.isCompactSummary !== true && e.isVisibleInTranscriptOnly !== true) {
    const content = rec(e.message).content
    if (typeof content === 'string') sentText(f, content)
    hearUser(f, e, at)
  }
}

function hearLines(f: Feed, text: string, cwd: string, coder?: HookedId): void {
  for (const line of text.split('\n')) {
    if (!WANTED.test(line)) continue
    try {
      for (const e of entriesOf(line, coder)) hear(f, e, cwd)
    } catch (err) {
      if (err instanceof SyntaxError) log.debug('chat line skipped', { path: f.path, err: 'not JSON' })
      else warnOnce(log, 'chat line unreadable', err, { path: f.path })
    }
  }
}

function follow(f: Feed, size: number, cwd: string, coder?: HookedId): void {
  const fd = openSync(f.path, 'r')
  try {
    const buf = Buffer.alloc(Math.min(CHUNK, size - f.offset))
    while (f.offset < size) {
      const n = readSync(fd, buf, 0, Math.min(buf.length, size - f.offset), f.offset)
      if (n <= 0) break
      f.offset += n
      const data = Buffer.concat([f.rest, buf.subarray(0, n)])
      const end = data.lastIndexOf(10)
      f.rest = Buffer.from(end < 0 ? data : data.subarray(end + 1))
      if (end >= 0) hearLines(f, data.subarray(0, end).toString('utf8'), cwd, coder)
    }
  } finally {
    closeSync(fd)
  }
}

const subagentsDir = (f: Feed): string => (f.isSub ? dirname(f.path) : join(f.path.replace(/\.jsonl$/, ''), 'subagents'))

function watchSubagents(f: Feed, cwd: string, since: number): void {
  if (!f.agentCalls.size) return
  readSubagents(subagentsDir(f), f.subs, cwd)
  for (const k of f.subs.values()) {
    const item = f.items[f.agentCalls.get(k.toolUseId) ?? -1]
    if (item?.kind !== ItemKind.Tool) continue
    const agent = subagentOf(k, { at: item.at, isFailed: item.state === ToolState.Failed, end: f.agentEnds.get(k.toolUseId) }, since)
    if (JSON.stringify(agent) !== JSON.stringify(item.agent)) f.items[item.n] = { ...item, agent, rev: ++f.rev }
  }
}

function agentsNow(f: Feed): Subagent[] {
  const asked = f.items.findLast(i => i.kind === ItemKind.You)?.n ?? -1
  return [...f.agentCalls.values()].flatMap(n => {
    const item = f.items[n]
    if (item.kind !== ItemKind.Tool || !item.agent) return []
    return n > asked || item.agent.state === SubagentState.Working ? [item.agent] : []
  })
}

const feeds = new Map<string, Feed>()

type Read = { cwd: string; coder?: HookedId; isSub?: boolean; since?: number }

function feedAt(path: string, { cwd, coder, isSub = false, since = 0 }: Read): Feed {
  let f = feeds.get(path)
  try {
    const st = statSync(path)
    const file = `${st.dev}:${st.ino}`
    if (!f || st.size < f.offset || f.file !== file) {
      f = emptyFeed(path, isSub, file)
      f.offset = Math.max(0, st.size - MOST_READ)
    }
    if (st.size > f.offset) follow(f, st.size, cwd, coder)
    watchSubagents(f, cwd, since)
    f.problem = ''
  } catch (err) {
    warnOnce(log, 'transcript unreadable', err, { path })
    f ??= emptyFeed(path, isSub)
    f.problem = errorMessage(err)
  }
  feeds.delete(path)
  feeds.set(path, f)
  for (const old of [...feeds.keys()].slice(0, Math.max(0, feeds.size - MOST_KEPT))) feeds.delete(old)
  return f
}

type Asked = { since?: string; before?: number }
type Page = { version: string; isWhole: boolean; items: ChatItem[]; hasOlder: boolean; running: ToolItem[]; queued: { text: string; images: number }[]; tasks: Task[]; agents: Subagent[]; mode: string; problem: string }

const NOTHING: Page = { tasks: [], agents: [], version: '', isWhole: true, items: [], hasOlder: false, running: [], queued: [], mode: '', problem: '' }
const bare = ({ rev: _, ...item }: Item): ChatItem => item

function pageOf(f: Feed, { since, before }: Asked): Page {
  const version = `${f.run}:${f.rev}`
  const running = [...f.started.values()].map((x, i) => ({ ...x, n: f.items.length + i }))
  const rest = { version, running, queued: f.queued.filter(q => typedText(q) !== null).map(withoutImagesLine), tasks: taskList(f.tasks), agents: agentsNow(f), mode: f.mode, problem: f.problem }
  if (before !== undefined) {
    const from = Math.max(0, Math.min(before, f.items.length) - PAGE)
    return { ...rest, isWhole: false, items: f.items.slice(from, Math.max(0, before)).map(bare), hasOlder: from > 0 }
  }
  const cut = since?.lastIndexOf(':') ?? -1
  const known = since !== undefined && since.slice(0, cut) === f.run ? Number(since.slice(cut + 1)) : Number.NaN
  const isKnown = Number.isInteger(known) && known <= f.rev
  const changed = isKnown ? f.items.filter(i => i.rev > known) : []
  if (isKnown && changed.length <= PAGE) return { ...rest, isWhole: false, items: changed.map(bare), hasOlder: false }
  const from = Math.max(0, f.items.length - PAGE)
  return { ...rest, isWhole: true, items: f.items.slice(from).map(bare), hasOlder: from > 0 }
}

type Talker = Pick<Agent, 'id' | 'cwd' | 'coder' | 'startedAt'>

export function feedOf(a: Talker, claudeDir = CLAUDE_DIR): Feed | null {
  const path = findTranscript(join(claudeDir, 'projects'), { sessionId: a.id, cwd: a.cwd, coder: a.coder })
  return path ? feedAt(path, { cwd: a.cwd, coder: a.coder, since: a.startedAt }) : null
}

function subagentFeed(a: Talker, id: string, claudeDir: string): Feed | null {
  const main = feedOf(a, claudeDir)
  if (!main) return null
  if (!main.subs.has(id)) readSubagents(subagentsDir(main), main.subs, a.cwd)
  const path = join(subagentsDir(main), `${id}.jsonl`)
  return main.subs.has(id) && existsSync(path) ? feedAt(path, { cwd: a.cwd, isSub: true, since: a.startedAt }) : null
}

export function chatPage(a: Talker, asked: Asked, claudeDir = CLAUDE_DIR): Page {
  const f = feedOf(a, claudeDir)
  return f ? pageOf(f, asked) : NOTHING
}

export function subagentPage(a: Talker, id: string, asked: Asked, claudeDir = CLAUDE_DIR): Page | null {
  const f = subagentFeed(a, id, claudeDir)
  return f && pageOf(f, asked)
}

export function runningTools(f: Feed | null): ToolItem[] {
  if (!f) return []
  return [...[...f.tools.values()].map(n => bare(f.items[n])).filter(i => i.kind === ItemKind.Tool), ...f.started.values()]
}

import { toolParts } from '../../agents/classify.ts'
import type { HookedId } from '../../agents/coders/coder.ts'
import type { Line } from '../../agents/lines.ts'
import { plainScreen } from '../../agents/screen.ts'
import { entriesOf } from '../../agents/tail.ts'
import { agentEnd, isCommand, parseNotification, typedText, withoutPasteTags } from '../../agents/transcript.ts'
import { list, time } from '../../core/coerce.ts'
import { withoutImagesLine } from '../../core/images.ts'
import { type JsonRecord, isRecord, maybeNum, rec, records, str } from '../../core/json.ts'
import { logger, warnOnce } from '../../core/log.ts'
import { t } from '../../core/text.ts'
import { modelName } from '../../settings/models.ts'
import { type Background, applyBackground, endBackground } from './background.ts'
import type { ChatItem, Question, Subagent } from './items.ts'
import { ItemKind, ToolState, isUnfinished } from './kinds.ts'
import { type End, reportIn } from './subagents.ts'
import { TASK_TOOLS, type Tasks, applyTasks } from './tasks.ts'

const log = logger('chat')

const KEEP_CHARS = 1500
const NOTE_CHARS = 48
const MOST_EARLY = 50
const WANTED = /"type":\s*"(?:user|assistant|system|attachment|queue-operation|permission-mode|call-started|USER_INPUT|PLANNER_RESPONSE)"|"source":\s*"MODEL"/

export type ToolItem = Extract<ChatItem, { kind: 'tool' }>
type TaskCall = { tool: string; input: JsonRecord }
export type Talker = { path: string; cwd: string; coder?: HookedId; isSub?: boolean; since?: number }
export type Queued = { n: number; at: number; text: string }
export type Entry = { n: number; rev: number; line: number; done: number; item: ChatItem | null }
export type Prompt = { n: number; before: number; parent: unknown; text: string; images: number }
export type Feed = { talker: Talker; start: number; end: number; line: number; rev: number; entries: Entry[]; tools: Map<string, number>; started: Map<string, ToolItem>; queued: Queued[]; mode: string; model: string; effort: string; stale: string; tasks: Tasks; background: Background; taskCalls: Map<string, TaskCall>; agentCalls: Map<string, number>; agentEnds: Map<string, End>; early: string[]; asked: number; parent: unknown; prompt: Prompt | null; unsent: number; cut: number; isPieces: boolean }

export const newFeed = (talker: Talker, start = 0, isPieces = false): Feed => ({ talker, start, end: start, line: start, rev: 0, entries: [], tools: new Map(), started: new Map(), queued: [], mode: '', model: '', effort: '', stale: '', tasks: new Map(), background: new Map(), taskCalls: new Map(), agentCalls: new Map(), agentEnds: new Map(), early: [], asked: -1, parent: undefined, prompt: null, unsent: -1, cut: 0, isPieces })

const copied = (s: string): string => Buffer.from(s).toString()
const middleCut = (s: string): string => (s.length <= KEEP_CHARS * 2 ? s : copied(`${s.slice(0, KEEP_CHARS)}\n…\n${s.slice(-KEEP_CHARS)}`))
const short = (s: string, most = NOTE_CHARS): string => copied(s.length > most ? `${s.slice(0, most - 1)}…` : s)

type Unnumbered<T> = T extends ChatItem ? Omit<T, 'n'> : never
type Part = Unnumbered<ChatItem>

function push(f: Feed, item: Part): number {
  const last = f.entries.at(-1)
  const n = last?.line === f.line ? last.n + 1 : f.line
  if (item.kind === ItemKind.You) f.asked = n
  return f.entries.push({ n, rev: ++f.rev, line: f.line, done: -1, item: { ...item, n } }) - 1
}

export const unanswered = (f: Feed): Prompt | null => (f.prompt && f.entries.at(-1)?.n === f.prompt.n ? f.prompt : null)

export function unsend(f: Feed): void {
  const prompt = unanswered(f)
  if (!prompt) return
  f.entries.pop()
  f.asked = prompt.before
  f.unsent = prompt.n
  f.prompt = null
  f.cut = ++f.rev
}

export function setMode(f: Feed, mode: string): void {
  if (mode !== f.mode) f.rev++
  f.mode = mode
}

function setModel(f: Feed, model: string, effort: string, stale = ''): void {
  if (model !== f.model || effort !== f.effort) f.rev++
  Object.assign(f, { model, effort, stale })
}

export const switchModel = (f: Feed, model: string, effort: string): void => setModel(f, model || f.model, effort, `${f.model}|${f.effort}`)

const SET_MODEL = /^Set model to (.+?)(?: for this session only| and saved\b.*?)?(?: with (\w+) effort)?$/
const SET_EFFORT = /^Set effort level to (\w+)\b/

function hearSwitch(f: Feed, said: string): void {
  const line = said.replaceAll('`', '').split('\n')[0].trim()
  const model = SET_MODEL.exec(line)
  if (model) setModel(f, model[1], model[2]?.toLowerCase() ?? (model[1] === f.model ? f.effort : ''))
  const effort = SET_EFFORT.exec(line)
  if (effort) setModel(f, f.model, effort[1].toLowerCase())
}

export const isLost = (f: Feed, q: Queued): boolean => q.at > 0 && q.at < (f.talker.since ?? 0)

function takeQueued(f: Feed, isIt: (q: Queued) => boolean): boolean {
  const own = f.queued.findIndex(q => !isLost(f, q) && isIt(q))
  const i = own < 0 ? f.queued.findIndex(isIt) : own
  if (i < 0) return false
  f.queued.splice(i, 1)
  return true
}

const USAGE_LIMIT = 'usage_limit_reached'
const LIMIT_TEXT = /\bhit your (?:[\w-]+ )?limit\b|\busage limit reached\b/i
const isLimitError = (e: JsonRecord, text: string): boolean => e.apiError === USAGE_LIMIT || LIMIT_TEXT.test(text)

const notice = (f: Feed, at: number, text: string, isBad = false, isLimit = false): void => {
  if (text) push(f, { kind: ItemKind.Notice, at, text, isBad, ...(isLimit ? { isLimit: true } : {}) })
}

const COMMAND = /^(\/[\w:.-]+)(?:\s+([\s\S]*))?$/
const TAGGED = /^<(local-command-stdout|local-command-stderr|bash-stdout|bash-stderr)>([\s\S]*?)<\/\1>/
const BASH = /^<bash-input>([\s\S]*?)<\/bash-input>/

function you(f: Feed, at: number, text: string, images: number, isSkill = false): void {
  const sent = withoutImagesLine(text)
  const command = isSkill ? COMMAND.exec(sent.text) : null
  if (!text && !images) return
  const before = f.asked
  const again = f.queued.findIndex(q => isLost(f, q) && typedText(q.text)?.trim() === text)
  if (again >= 0) f.queued.splice(again, 1)
  push(f, { kind: ItemKind.You, at, text: command ? (command[2] ?? '') : sent.text, command: command?.[1] ?? '', images: images || sent.images })
  f.prompt = { n: f.asked, before, parent: f.parent, text, images }
}

function hearEnd(f: Feed, at: number, said: string): void {
  if (endBackground(f.background, said)) f.rev++
  const end = agentEnd(said)
  if (end) f.agentEnds.set(end.call, { ...end, at })
}

function hearText(f: Feed, at: number, text: string, images = 0): void {
  const said = text.trim()
  if (said.startsWith('<task-notification>')) {
    notice(f, at, parseNotification(said)?.summary ?? '')
    const i = f.early.indexOf(said)
    if (i < 0) hearEnd(f, at, said)
    else f.early.splice(i, 1)
    return
  }
  const shell = BASH.exec(said)
  if (shell) {
    you(f, at, `! ${shell[1]}`, 0)
    return
  }
  const printed = TAGGED.exec(said)
  if (printed) {
    const out = plainScreen(printed[2]).trim()
    if (printed[1] === 'local-command-stdout') hearSwitch(f, out)
    notice(f, at, middleCut(out), printed[1].endsWith('stderr'))
    return
  }
  if (said.startsWith('[Request interrupted')) {
    notice(f, at, t('chat.interrupted'))
    return
  }
  const typed = typedText(text)
  if (typed !== null) you(f, at, typed.trim(), images, isCommand(said))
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
  const i = push(f, toolOf(at, id, name, rec(block.input), cwd))
  if (id) f.tools.set(id, i)
  if (id && startsAgent(name)) f.agentCalls.set(id, i)
}

function start(f: Feed, at: number, e: JsonRecord, cwd: string): void {
  const id = str(e.toolUseId)
  if (!id || f.tools.has(id) || TASK_TOOLS.has(str(e.name))) return
  f.started.set(id, { ...toolOf(at, id, str(e.name), rec(e.input), cwd), n: f.line })
  f.rev++
}

const settle = (f: Feed, entry: Entry, item: ToolItem): void => void Object.assign(entry, { item, done: f.line, rev: ++f.rev })

function finish(f: Feed, block: JsonRecord, result: unknown): void {
  const id = str(block.tool_use_id)
  if (f.started.delete(id)) f.rev++
  const task = f.taskCalls.get(id)
  if (task) {
    f.taskCalls.delete(id)
    if (block.is_error === true) log.debug('task call failed', { path: f.talker.path, id, tool: task.tool })
    else applyTasks(f.tasks, task.tool, task.input, result)
    f.rev++
    return
  }
  const entry = f.entries[f.tools.get(id) ?? -1]
  const was = entry?.item
  if (was?.kind !== ItemKind.Tool) return
  f.tools.delete(id)
  const answers = rec(rec(result).answers)
  const isFailed = block.is_error === true
  const output = outputOf(block.content)
  const shown = isFailed && DENIED.test(output) ? { note: t('chat.denied'), out: '', add: 0, del: 0 } : resultOf(was.name, output, rec(result))
  if (!isFailed && applyBackground(f.background, was, result, was.at)) f.rev++
  settle(f, entry, { ...was, ...shown, state: isFailed ? ToolState.Failed : ToolState.Done, answers: was.questions.map(q => str(answers[q.question])) })
}

function closeTools(f: Feed): void {
  for (const i of f.tools.values()) {
    const { item } = f.entries[i]
    if (item?.kind === ItemKind.Tool) settle(f, f.entries[i], { ...item, state: ToolState.Failed })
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
  const typed = texts.flatMap(s => typedText(s) ?? [])
  if (typed.length || images) you(f, at, typed.join('\n').trim(), images, texts.some(isCommand))
  else for (const s of texts) hearText(f, at, s)
}

function hearAgent(f: Feed, e: JsonRecord, at: number, cwd: string): void {
  const msg = rec(e.message)
  const model = str(msg.model)
  if (model && model !== '<synthetic>' && `${modelName(model)}|${str(e.effort)}` !== f.stale) setModel(f, modelName(model), str(e.effort))
  for (const b of records(msg.content)) {
    if (b.type === 'text' && str(b.text).trim()) {
      const text = str(b.text).trim()
      if (e.isApiErrorMessage === true) notice(f, at, text, true, isLimitError(e, text))
      else if (msg.model !== '<synthetic>') push(f, { kind: ItemKind.Agent, at, text })
    }
    if (b.type === 'tool_use') use(f, at, b, cwd)
  }
}

function hearQueue(f: Feed, e: JsonRecord, at: number): void {
  const content = str(e.content)
  const said = content.trim()
  if (e.operation === 'enqueue' && said.startsWith('<task-notification>')) {
    hearEnd(f, at, said)
    f.early = [...f.early, said].slice(-MOST_EARLY)
  }
  if (e.operation === 'enqueue') f.queued.push({ n: f.line, at, text: content })
  else if (e.operation === 'dequeue' && !content) takeQueued(f, () => true)
  else if (content) takeQueued(f, q => q.text === content)
  else if (e.operation === 'popAll') f.queued = f.queued.filter(q => isLost(f, q))
  f.rev++
}

function hearSystem(f: Feed, e: JsonRecord, at: number): void {
  if (e.subtype === 'local_command') hearText(f, at, str(e.content))
  if (e.subtype === 'compact_boundary') notice(f, at, t('chat.compacted'))
}

function sentText(f: Feed, text: string): void {
  const said = withoutPasteTags(text).trim()
  if (takeQueued(f, q => withoutPasteTags(q.text).trim() === said)) f.rev++
}

function hear(f: Feed, e: unknown, cwd: string): void {
  if (!isRecord(e) || (e.isSidechain === true && !f.talker.isSub)) return
  if (!f.isPieces && 'parentUuid' in e && unanswered(f)?.parent === e.parentUuid) unsend(f)
  f.parent = e.parentUuid
  const at = time(e.timestamp)
  if (e.type === 'permission-mode') {
    setMode(f, str(e.permissionMode))
  } else if (e.type === 'call-started') start(f, at, e, cwd)
  else if (e.type === 'queue-operation') hearQueue(f, e, at)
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

export function hearLines(f: Feed, lines: readonly Line[]): void {
  const { path, cwd, coder } = f.talker
  for (const { at, text } of lines) {
    if (!WANTED.test(text)) continue
    f.line = at
    try {
      for (const e of entriesOf(text, coder)) hear(f, e, cwd)
    } catch (err) {
      if (err instanceof SyntaxError) log.debug('chat line skipped', { path, err: 'not JSON' })
      else warnOnce(log, 'chat line unreadable', err, { path })
    }
  }
}

export const runningIn = (f: Feed): ToolItem[] => [...[...f.tools.values()].flatMap(i => f.entries[i].item ?? []).filter(x => x.kind === ItemKind.Tool), ...f.started.values()]

export const agentsNow = (f: Feed): Subagent[] =>
  [...f.agentCalls.values()].flatMap(i => {
    const { n, item } = f.entries[i]
    if (item?.kind !== ItemKind.Tool || !item.agent) return []
    return n > f.asked || isUnfinished(item.agent.state) ? [item.agent] : []
  })

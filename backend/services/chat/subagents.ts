import { closeSync, openSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { setImmediate as othersTurn } from 'node:timers/promises'
import { toolParts } from '../../agents/classify.ts'
import { bytesNow } from '../../agents/lines.ts'
import { plain, short } from '../../agents/text.ts'
import type { AgentEnd } from '../../agents/transcript.ts'
import { time } from '../../core/coerce.ts'
import { type JsonRecord, isRecord, readJsonFile, rec, records, str } from '../../core/json.ts'
import { errCode, logger, onceLogger, warnOnce } from '../../core/log.ts'
import type { Subagent } from './items.ts'
import { SubagentState, isUnfinished } from './kinds.ts'

const log = logger('chat')

const TAIL = 64 * 1024
const DOING_CHARS = 120
const AT_ONCE = 16
const META = '.meta.json'
const INTERRUPTED = '[Request interrupted'
const HANDBACK = 'SubagentHandback'

export const reportIn = (tool: string, input: JsonRecord): string => (tool === HANDBACK ? str(input.message).trim() : '')

type Known = { id: string; toolUseId: string; name: string; type: string; isFinished: boolean; size: number; endedAt: number; tool: string; said: string; isCut: boolean; lastAt: number; isOpen: boolean }
export type Subagents = Map<string, Known>

const logPath = (dir: string, id: string): string => join(dir, `${id}.jsonl`)

function lastBytes(path: string, size: number): string {
  const file = openSync(path, 'r')
  try {
    const length = Math.min(TAIL, size)
    return bytesNow(file, size - length, length).toString('utf8')
  } finally {
    closeSync(file)
  }
}

type Tail = { path: string; size: number; cwd: string }

function lastSteps({ path, size, cwd }: Tail): Pick<Known, 'tool' | 'said' | 'isCut' | 'lastAt' | 'isOpen'> {
  const steps = { tool: '', said: '', isCut: false, lastAt: 0, isOpen: true }
  for (const line of lastBytes(path, size).split('\n').slice(size <= TAIL ? 0 : 1)) {
    let e: unknown
    try {
      e = JSON.parse(line)
    } catch (err) {
      if (!(err instanceof SyntaxError)) throw err
      if (line) log.debug('subagent line skipped', { path, err: 'not JSON' })
      continue
    }
    if (!isRecord(e) || (e.type !== 'assistant' && e.type !== 'user')) continue
    const content = rec(e.message).content
    const blocks = typeof content === 'string' ? [{ type: 'text', text: content }] : records(content)
    steps.isCut = e.type === 'user' && blocks.some(b => str(b.text).startsWith(INTERRUPTED))
    steps.lastAt = time(e.timestamp)
    steps.isOpen = e.type === 'user' || blocks.some(b => b.type === 'tool_use' && str(b.name) !== HANDBACK)
    if (e.type === 'user') continue
    for (const b of blocks) {
      if (b.type === 'text' && str(b.text).trim()) steps.said = short(plain(b.text), DOING_CHARS)
      if (b.type !== 'tool_use') continue
      const report = reportIn(str(b.name), rec(b.input))
      if (report) {
        steps.said = short(plain(report), DOING_CHARS)
        continue
      }
      const { name, arg } = toolParts({ name: str(b.name), input: rec(b.input) }, cwd)
      steps.tool = `${name} ${arg}`.trim()
    }
  }
  return steps
}

function look(dir: string, id: string, was: Known | undefined, cwd: string): Known | null {
  const path = logPath(dir, id)
  const { size, mtimeMs } = statSync(path)
  if (was?.isFinished && was.size === size) return was
  const meta = rec(readJsonFile(join(dir, `${id}${META}`), onceLogger(log), 'subagent meta unreadable'))
  const toolUseId = str(meta.toolUseId)
  if (!toolUseId) return null
  const about = { id, toolUseId, name: str(meta.description), type: str(meta.agentType), isFinished: meta.finished === true, size, endedAt: Math.round(mtimeMs) }
  if (was?.size === size) return { ...was, ...about }
  const now = lastSteps({ path, size, cwd })
  return { ...about, tool: now.tool || (was?.tool ?? ''), said: now.said || (was?.said ?? ''), isCut: now.isCut, lastAt: now.lastAt || about.endedAt, isOpen: now.isOpen }
}

export async function readSubagents(dir: string, known: Subagents, cwd: string): Promise<void> {
  let files: string[]
  try {
    files = readdirSync(dir)
  } catch (err) {
    if (errCode(err) !== 'ENOENT') warnOnce(log, 'subagents folder unreadable', err, { path: dir })
    return
  }
  let read = 0
  for (const id of files.filter(f => f.endsWith(META)).map(f => f.slice(0, -META.length))) {
    try {
      const was = known.get(id)
      const now = look(dir, id, was, cwd)
      if (now) known.set(id, now)
      if (now && now.size !== was?.size) read++
    } catch (err) {
      if (errCode(err) !== 'ENOENT') warnOnce(log, 'subagent unreadable', err, { path: logPath(dir, id) })
    }
    if (read < AT_ONCE) continue
    read = 0
    // ast-grep-ignore: await-in-loop
    await othersTurn()
  }
}

export type End = Omit<AgentEnd, 'call'> & { at: number }
export type Call = { at: number; isFailed: boolean; end?: End }

const LAST_WRITE_MS = 5000
const KILLED: ReadonlySet<string> = new Set(['killed', 'stopped'])

function stateOf(k: Known, call: Call, since: number): SubagentState {
  const end = call.end && k.endedAt <= call.end.at + LAST_WRITE_MS ? call.end.status : ''
  if (k.isCut || KILLED.has(end)) return SubagentState.Stopped
  if (call.isFailed || end === 'failed') return SubagentState.Failed
  const pausedAt = call.end?.isPause ? call.end.at : 0
  const isWaiting = k.lastAt <= pausedAt
  const isBack = pausedAt > 0 && !isWaiting && k.isOpen
  if (k.isFinished && !isWaiting && !isBack) return SubagentState.Done
  if (k.endedAt < since) return SubagentState.Stopped
  return isWaiting ? SubagentState.Waiting : SubagentState.Working
}

export function subagentOf(k: Known, call: Call, since: number): Subagent {
  const state = stateOf(k, call, since)
  const isGoing = isUnfinished(state)
  return { id: k.id, name: k.name, type: k.type, state, doing: isGoing ? k.tool : k.said, startedAt: call.at, endedAt: isGoing ? 0 : k.endedAt }
}

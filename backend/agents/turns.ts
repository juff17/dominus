import { fstatSync } from 'node:fs'
import { join } from 'node:path'
import type { Agent } from './classify.ts'
import { describeTool } from './classify.ts'
import type { HookedId } from './coders/coder.ts'
import { IN_BACKGROUND, type Line, lineAt, linesBefore, linesFrom, withFile } from './lines.ts'
import { entriesOf, findTranscript } from './tail.ts'
import { typedText, withoutPasteTags } from './transcript.ts'
import { errorMessage, logger, warnOnce } from '../core/log.ts'
import { CLAUDE_DIR } from '../core/paths.ts'
import { isRecord } from '../core/json.ts'

const log = logger('dominusd')

const TurnRole = { User: 'user', Assistant: 'assistant', Tool: 'tool' } as const
type TurnRole = (typeof TurnRole)[keyof typeof TurnRole]
export type Turn = { role: TurnRole; at: number; text: string }
export type TranscriptPage = { turns: Turn[]; nextCursor: string | null }

const atOf = (v: unknown): number => (typeof v === 'string' ? Date.parse(v) || 0 : 0)

function readLine(line: string, path: string, coder?: HookedId): unknown[] {
  try {
    return entriesOf(line, coder)
  } catch (err) {
    if (err instanceof SyntaxError) log.debug('transcript line skipped', { path, err: 'not JSON' })
    else warnOnce(log, 'transcript line unreadable', err, { path })
    return []
  }
}

const turnsOf = (line: string, path: string, cwd = '', coder?: HookedId): Turn[] => readLine(line, path, coder).flatMap(e => turnsIn(e, cwd))

const shownText = (text: string): string => (text.startsWith('<') && !text.startsWith('<pasted_content ') ? '' : withoutPasteTags(text).trim())

function turnsIn(e: unknown, cwd: string): Turn[] {
  if (!isRecord(e) || (e.type !== 'user' && e.type !== 'assistant') || e.isSidechain === true || e.isMeta === true) return []
  const msg = e.message
  if (!isRecord(msg)) return []
  const at = atOf(e.timestamp)
  const role = e.type
  const content = msg.content
  if (typeof content === 'string') {
    const text = shownText(content)
    return text ? [{ role, at, text }] : []
  }
  if (!Array.isArray(content)) return []
  const out: Turn[] = []
  for (const b of content) {
    if (!isRecord(b)) continue
    const text = b.type === 'text' && typeof b.text === 'string' ? shownText(b.text) : ''
    if (text) out.push({ role, at, text })
    if (b.type === 'tool_use' && typeof b.name === 'string') {
      const input = isRecord(b.input) ? b.input : {}
      out.push({ role: TurnRole.Tool, at, text: describeTool({ name: b.name, input }, cwd) || b.name })
    }
  }
  return out
}

const mayHoldText = (line: string): boolean => (line.includes('"type":"assistant"') ? line.includes('"type":"text"') : line.includes('"type":"user"') && !line.includes(',"toolUseResult":'))

function saidIn(e: unknown): string[] {
  if (!isRecord(e) || e.isSidechain === true || e.isMeta === true || !isRecord(e.message)) return []
  const { content } = e.message
  const texts = typeof content === 'string' ? [content] : Array.isArray(content) ? content.flatMap(b => (isRecord(b) && b.type === 'text' && typeof b.text === 'string' ? [b.text] : [])) : []
  if (e.type === 'assistant') return texts
  return e.type === 'user' ? texts.flatMap(text => typedText(text) ?? []) : []
}

export const saidOn = (line: string, path: string, coder?: HookedId): string[] =>
  coder || mayHoldText(line) ? readLine(line, path, coder).flatMap(saidIn).map(text => text.trim()).filter(Boolean) : []

type Placed = { turn: Turn; line: number; k: number }
const CURSOR = /^(\d{1,15})\.(\d{1,15})$/
const OLD_CURSOR = /^\d{1,15}$/

const cursorOf = (x: Placed): string => `${x.line}.${x.k}`

async function reading<T>(path: string, none: T | null, read: (file: number, size: number) => Promise<T>): Promise<T> {
  try {
    return await withFile(path, file => read(file, fstatSync(file).size))
  } catch (err) {
    log.warn('transcript unreadable', { path, err: errorMessage(err) })
    if (none === null) throw err
    return none
  }
}

const NONE: TranscriptPage = { turns: [], nextCursor: null }

export async function transcriptPage(a: Pick<Agent, 'id' | 'cwd' | 'coder'>, cursor: string | null, limit: number, claudeDir = CLAUDE_DIR): Promise<TranscriptPage> {
  const path = findTranscript(join(claudeDir, 'projects'), { sessionId: a.id, cwd: a.cwd, coder: a.coder })
  if (!path) return NONE
  const placed = ({ at, text }: Line): Placed[] => turnsOf(text, path, a.cwd, a.coder).map((turn, k) => ({ turn, line: at, k }))

  async function before(file: number, to: number, last: readonly Placed[]): Promise<TranscriptPage> {
    const found = last.toReversed()
    for await (const lines of linesBefore(file, to)) {
      for (const line of lines.toReversed()) {
        if (found.length > limit) break
        found.push(...placed(line).toReversed())
      }
      if (found.length > limit) break
    }
    const shown = found.slice(0, limit)
    const first = shown.at(-1)
    return { turns: shown.map(x => x.turn), nextCursor: first && found.length > limit ? cursorOf(first) : null }
  }

  async function beforeCount(file: number, size: number, count: number): Promise<TranscriptPage> {
    let left = count
    for await (const { lines } of linesFrom(file, 0, size)) {
      for (const line of lines) {
        const here = placed(line)
        if (here.length >= left) return before(file, line.at, here.slice(0, left))
        left -= here.length
      }
    }
    return before(file, size, [])
  }

  return reading(path, cursor === null ? NONE : null, async (file, size) => {
    if (cursor === null) return before(file, size, [])
    const [, line, k] = CURSOR.exec(cursor) ?? []
    if (line !== undefined) return before(file, Math.min(Number(line), size), Number(k) ? placed(await lineAt(file, Number(line))).slice(0, Number(k)) : [])
    return OLD_CURSOR.test(cursor) && Number(cursor) > 0 ? beforeCount(file, size, Number(cursor)) : NONE
  })
}

export const typedTurns = (path: string, cwd = '', coder?: HookedId): Promise<string[]> =>
  reading<string[]>(path, [], async (file, size) => {
    const typed: string[] = []
    for await (const { lines } of linesFrom(file, 0, size, IN_BACKGROUND)) {
      for (const { text } of lines) {
        if (!coder && !text.includes('"user"')) continue
        for (const turn of turnsOf(text, path, cwd, coder)) if (turn.role === TurnRole.User) typed.push(turn.text)
      }
    }
    return typed
  })

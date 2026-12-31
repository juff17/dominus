import { closeSync, openSync, readSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { Agent } from './classify.ts'
import { describeTool } from './classify.ts'
import type { HookedId } from './coders/coder.ts'
import { entriesOf, findTranscript } from './tail.ts'
import { typedText } from './transcript.ts'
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

function turnsIn(e: unknown, cwd: string): Turn[] {
  if (!isRecord(e) || (e.type !== 'user' && e.type !== 'assistant') || e.isSidechain === true || e.isMeta === true) return []
  const msg = e.message
  if (!isRecord(msg)) return []
  const at = atOf(e.timestamp)
  const role = e.type
  const content = msg.content
  if (typeof content === 'string') return content.trim() && !content.startsWith('<') ? [{ role, at, text: content.trim() }] : []
  if (!Array.isArray(content)) return []
  const out: Turn[] = []
  for (const b of content) {
    if (!isRecord(b)) continue
    if (b.type === 'text' && typeof b.text === 'string' && b.text.trim() && !b.text.startsWith('<')) out.push({ role, at, text: b.text.trim() })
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

type Read = { offset: number; rest: string; turns: Turn[] }
const reads = new Map<string, Read>()
const MOST_KEPT = 4
const MAX_READ = 256 * 1024 * 1024
const CHUNK = 4 * 1024 * 1024

export function readTurns(path: string, cwd = '', coder?: HookedId): Turn[] {
  let size: number
  try {
    size = statSync(path).size
  } catch (err) {
    log.warn('transcript unreadable', { path, err: errorMessage(err) })
    return []
  }
  let r = reads.get(path)
  if (!r || size < r.offset) r = { offset: Math.max(0, size - MAX_READ), rest: '', turns: [] }
  reads.delete(path)
  reads.set(path, r)
  for (const old of [...reads.keys()].slice(0, Math.max(0, reads.size - MOST_KEPT))) reads.delete(old)
  if (size === r.offset) return r.turns
  let fd: number
  try {
    fd = openSync(path, 'r')
  } catch (err) {
    log.warn('transcript unreadable', { path, err: errorMessage(err) })
    return r.turns
  }
  try {
    const buf = Buffer.alloc(Math.min(CHUNK, size - r.offset))
    while (r.offset < size) {
      const n = readSync(fd, buf, 0, Math.min(buf.length, size - r.offset), r.offset)
      if (n <= 0) break
      r.offset += n
      const text = r.rest + buf.subarray(0, n).toString('latin1')
      const end = text.lastIndexOf('\n')
      r.rest = end < 0 ? text : text.slice(end + 1)
      if (end >= 0) for (const line of text.slice(0, end).split('\n')) r.turns.push(...turnsOf(Buffer.from(line, 'latin1').toString('utf8'), path, cwd, coder))
    }
  } catch (err) {
    log.warn('transcript unreadable', { path, err: errorMessage(err) })
  } finally {
    closeSync(fd)
  }
  return r.turns
}

function page(turns: readonly Turn[], cursor: string | null, limit: number): TranscriptPage {
  const end = cursor === null ? turns.length : Math.max(0, Math.min(turns.length, Number(cursor) || 0))
  const start = Math.max(0, end - limit)
  return { turns: turns.slice(start, end).reverse(), nextCursor: start > 0 ? String(start) : null }
}

export function transcriptPage(a: Pick<Agent, 'id' | 'cwd' | 'coder'>, cursor: string | null, limit: number, claudeDir = CLAUDE_DIR): TranscriptPage {
  const path = findTranscript(join(claudeDir, 'projects'), { sessionId: a.id, cwd: a.cwd, coder: a.coder })
  return page(path ? readTurns(path, a.cwd, a.coder) : [], cursor, limit)
}

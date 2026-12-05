// An agent's conversation as turns for the desktop's Transcript tab, read
// from Claude Code's JSONL transcript (agents/tail.ts finds it): what you
// said, what it said, and each tool call as one line. Paged from the end,
// newest first, by a cursor that is the line to stop before.

import { closeSync, openSync, readSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { Agent } from '../agents/classify.ts'
import { describeTool } from '../agents/classify.ts'
import { findTranscript } from '../agents/tail.ts'
import { errorMessage, logger } from '../core/log.ts'
import { CLAUDE_DIR } from '../core/paths.ts'
import { isObj } from './http.ts'

const log = logger('dominusd')

export type Turn = { role: 'user' | 'assistant' | 'tool'; at: number; text: string }
export type TranscriptPage = { turns: Turn[]; nextCursor: string | null }

const atOf = (v: unknown): number => (typeof v === 'string' ? Date.parse(v) || 0 : 0)

// One JSONL line's turns: a message's text blocks, and each tool_use.
export function turnsOf(line: string, cwd = ''): Turn[] {
  let e: unknown
  try {
    e = JSON.parse(line)
  } catch {
    return []
  }
  if (!isObj(e) || (e.type !== 'user' && e.type !== 'assistant') || e.isSidechain === true || e.isMeta === true) return []
  const msg = e.message
  if (!isObj(msg)) return []
  const at = atOf(e.timestamp)
  const role = e.type
  const content = msg.content
  if (typeof content === 'string') return content.trim() && !content.startsWith('<') ? [{ role, at, text: content.trim() }] : []
  if (!Array.isArray(content)) return []
  const out: Turn[] = []
  for (const b of content) {
    if (!isObj(b)) continue
    if (b.type === 'text' && typeof b.text === 'string' && b.text.trim() && !b.text.startsWith('<')) out.push({ role, at, text: b.text.trim() })
    if (b.type === 'tool_use' && typeof b.name === 'string') {
      const input = isObj(b.input) ? b.input : {}
      out.push({ role: 'tool', at, text: describeTool({ name: b.name, input }, cwd) || b.name })
    }
  }
  return out
}

// Each transcript's turns as read so far, so a page reads only what was
// added since: a long session's JSONL runs to tens of megabytes, and reading
// it whole for every page held up dominusd's ticks and streams. A few kept,
// the last asked first; past MAX_READ only the end is read.
type Read = { offset: number; rest: string; turns: Turn[] }
const reads = new Map<string, Read>()
const MOST_KEPT = 4
const MAX_READ = 256 * 1024 * 1024
const CHUNK = 4 * 1024 * 1024

export function readTurns(path: string, cwd = ''): Turn[] {
  let size: number
  try {
    size = statSync(path).size
  } catch (err) {
    log.warn('transcript unreadable', { path, err: errorMessage(err) })
    return []
  }
  let r = reads.get(path)
  // Shorter than read: written afresh, so read again.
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
      // A line split across chunks, or a character, waits for the rest.
      const text = r.rest + buf.subarray(0, n).toString('latin1')
      const end = text.lastIndexOf('\n')
      r.rest = end < 0 ? text : text.slice(end + 1)
      if (end >= 0) for (const line of text.slice(0, end).split('\n')) r.turns.push(...turnsOf(Buffer.from(line, 'latin1').toString('utf8'), cwd))
    }
  } catch (err) {
    log.warn('transcript unreadable', { path, err: errorMessage(err) })
  } finally {
    closeSync(fd)
  }
  return r.turns
}

export function page(turns: readonly Turn[], cursor: string | null, limit: number): TranscriptPage {
  const end = cursor === null ? turns.length : Math.max(0, Math.min(turns.length, Number(cursor) || 0))
  const start = Math.max(0, end - limit)
  return { turns: turns.slice(start, end).reverse(), nextCursor: start > 0 ? String(start) : null }
}

export function transcriptPage(a: Pick<Agent, 'id' | 'cwd'>, cursor: string | null, limit: number, claudeDir = CLAUDE_DIR): TranscriptPage {
  const path = findTranscript(join(claudeDir, 'projects'), { sessionId: a.id, cwd: a.cwd })
  return page(path ? readTurns(path, a.cwd) : [], cursor, limit)
}

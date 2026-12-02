// An agent's conversation as turns for the desktop's Transcript tab, read
// from Claude Code's JSONL transcript (agents/tail.ts finds it): what you
// said, what it said, and each tool call as one line. Paged from the end,
// newest first, by a cursor that is the line to stop before.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Agent } from '../agents/classify.ts'
import { describeTool } from '../agents/classify.ts'
import { findTranscript } from '../agents/tail.ts'
import { CLAUDE_DIR } from '../core/paths.ts'
import { isObj } from './http.ts'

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

export function readTurns(path: string, cwd = ''): Turn[] {
  let text: string
  try {
    text = readFileSync(path, 'utf8')
  } catch {
    return []
  }
  return text.split('\n').flatMap(l => turnsOf(l, cwd))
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

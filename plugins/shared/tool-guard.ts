import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { HookedCoder, HookedId, ToolEvent } from '../../backend/agents/coders/coder.ts'
import { hooked, isHooked } from '../../backend/agents/coders/hooked.ts'
import { type JsonRecord, isRecord, rec } from '../../backend/core/json.ts'
import { logger } from '../../backend/core/log.ts'
import { CANT_READ_REASON, decide } from '../dominus/lib/ts/approval-guard.ts'
import { main as ticketReason } from '../dominus/lib/ts/ticket-guard.ts'

const LOG = logger('tool_guard')
const FETCH = fileURLToPath(new URL('../dominus/hooks/fetch-before-worktree.sh', import.meta.url))
const FETCH_MS = 35_000

const entriesWith = (coder: HookedCoder) => (path: string): JsonRecord[] => {
  let raw = ''
  try {
    raw = readFileSync(path, 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return []
    LOG.error('transcript unreadable', { path, err })
    throw err
  }
  return raw
    .split('\n')
    .filter(Boolean)
    .flatMap(line => {
      try {
        return coder.entriesOf(line).filter(isRecord)
      } catch (err) {
        LOG.debug('transcript line skipped', { path, err })
        return []
      }
    })
}

function reasonFor(coder: HookedCoder, tool: ToolEvent, input: string): string | null {
  if (!tool.name.startsWith('mcp__')) return decide(input)
  return ticketReason(() => input, process.env, entriesWith(coder))
}

function fetchFirst(input: string): void {
  const r = spawnSync(FETCH, { input, encoding: 'utf8', timeout: FETCH_MS })
  if (r.error || r.stdout.trim()) LOG.warn('fetch before worktree failed', { err: r.error ?? r.stdout.trim() })
}

function answer(coder: HookedCoder, event: JsonRecord): JsonRecord {
  const tool = coder.toolOf(event)
  if (!tool) return coder.refusal(CANT_READ_REASON)
  const input = JSON.stringify({
    hook_event_name: 'PreToolUse',
    tool_name: tool.name,
    tool_input: tool.input,
    cwd: tool.cwd,
    ...(tool.sessionId ? { transcript_path: coder.transcriptOf(tool.sessionId) } : {}),
  })
  const reason = reasonFor(coder, tool, input)
  if (reason) return coder.refusal(reason)
  if (tool.name === 'Bash' && String(tool.input.command).includes('worktree')) fetchFirst(input)
  return {}
}

export function answerTo(id: HookedId, input: string): JsonRecord {
  const coder = hooked(id)
  try {
    return answer(coder, rec(JSON.parse(input)))
  } catch (err) {
    LOG.error('guard failed', { id, err })
    return coder.refusal(CANT_READ_REASON)
  }
}

if (import.meta.main) {
  const id = process.argv[2]
  if (!isHooked(id)) {
    LOG.error('unknown coding agent', { id })
    throw new Error(`unknown coding agent: ${id ?? ''}`)
  }
  process.stdout.write(`${JSON.stringify(answerTo(id, readFileSync(0, 'utf8')))}\n`)
}

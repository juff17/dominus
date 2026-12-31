import { text } from 'node:stream/consumers'
import { isRecord, str } from '../../core/json.ts'
import { call } from '../../core/api.ts'
import { file } from '../../core/contract.ts'
import { errorMessage, logger } from '../../core/log.ts'
import { StartedBy, ensureApi } from '../../core/start.ts'
import { authHeader } from '../../core/token.ts'
import { callerPid } from '../../mcp/caller.ts'
import { UNKNOWN } from '../../services/logs/context.ts'
import { fenced } from '../../services/logs/say.ts'

const log = logger('logs_hook')
const ANSWER_MS = 1500
const WOKEN = '<task-notification'

export function askOf(input: unknown): { refs: string[]; isWhole: boolean } | null {
  if (!isRecord(input)) return null
  if (input.hook_event_name === 'SessionStart') return { refs: [], isWhole: true }
  const prompt = str(input.prompt)
  if (!prompt.trim() || prompt.trimStart().startsWith(WOKEN) || prompt.startsWith('/')) return null
  return { refs: [...new Set([...prompt.matchAll(/\[[^[\]\n]*#(k\d+)\]/g)].map(m => m[1] ?? ''))], isWhole: false }
}

async function block(ask: { refs: string[]; isWhole: boolean }): Promise<string> {
  const started = performance.now()
  try {
    const sock = file('api')
    const headers = () => ({ ...authHeader(file('mcpToken')), 'dominus-caller': String(callerPid()) })
    const q = new URLSearchParams({ refs: ask.refs.join(','), whole: String(ask.isWhole), since: String(Date.now() - Math.round(performance.now() - started)) })
    const r = await Promise.race([
      ensureApi(StartedBy.Hook, { socketPath: sock, waitMs: ANSWER_MS }).then(isUp => (isUp ? call('GET', `/v1/logs/context?${q}`, undefined, sock, { headers, timeoutMs: ANSWER_MS }) : null)),
      new Promise<null>(resolve => setTimeout(() => resolve(null), ANSWER_MS + 200)),
    ])
    if (r?.status === 200 && isRecord(r.body) && typeof r.body.block === 'string') return r.body.block
    log.warn('context not read', { status: r?.status ?? 0, ms: Math.round(performance.now() - started) })
  } catch (err) {
    log.warn('context not read', { err: errorMessage(err), ms: Math.round(performance.now() - started) })
  }
  return fenced(UNKNOWN)
}

if (import.meta.main) {
  let input: unknown = null
  try {
    input = JSON.parse(await text(process.stdin))
  } catch (err) {
    log.warn('hook input unreadable', { err: errorMessage(err) })
  }
  const ask = askOf(input)
  if (ask) process.stdout.write(`${await block(ask)}\n`)
  process.exit(0)
}

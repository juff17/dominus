import { setTimeout as sleep } from 'node:timers/promises'
import { call } from '../../core/api.ts'
import { file } from '../../core/contract.ts'
import { errorMessage, logger } from '../../core/log.ts'
import { isRecord } from '../../core/json.ts'
import { StartedBy, ensureApi } from '../../core/start.ts'
import { authHeader } from '../../core/token.ts'
import { claudePid } from '../../mcp/caller.ts'

const log = logger('mcp')
const MOST_MS = 8000
const START_MS = 5000
const AGAIN_MS = 200

const start = (socketPath: string, waitMs: number): Promise<boolean> => ensureApi(StartedBy.Agent, { socketPath, waitMs })

export async function tokenOf(pid: number, ensure = start): Promise<string> {
  const end = Date.now() + MOST_MS
  const sock = file('api')
  const headers = () => ({ ...authHeader(file('mcpToken')), 'dominus-caller': String(pid) })
  let why = ''
  do {
    const left = Math.max(1, Math.min(START_MS, (end - Date.now()) / 2))
    try {
      if (!(await ensure(sock, left))) why = 'dominusd is not running and could not be started'
      else {
        const r = await call('POST', '/v1/mcp/sessions', {}, sock, { headers, timeoutMs: left })
        if (r.status === 201 && isRecord(r.body) && typeof r.body.token === 'string') return r.body.token
        why = isRecord(r.body) && typeof r.body.title === 'string' ? r.body.title : `dominusd answered ${r.status}`
      }
    } catch (err) {
      why = errorMessage(err)
    }
    await sleep(AGAIN_MS)
  } while (Date.now() < end)
  throw new Error(why)
}

if (import.meta.main) {
  const started = performance.now()
  const pid = claudePid()
  try {
    const token = await tokenOf(pid)
    process.stdout.write(`${JSON.stringify({ Authorization: `Bearer ${token}` })}\n`)
  } catch (err) {
    log.error('session not connected', { pid, err, ms: Math.round(performance.now() - started) })
    process.stderr.write(`dominus: ${errorMessage(err)}\n`)
    process.exitCode = 1
  }
}

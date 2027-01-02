import { text } from 'node:stream/consumers'
import { call } from '../../core/api.ts'
import { rec } from '../../core/json.ts'
import { logger } from '../../core/log.ts'
import { type Turn, askedOf, waitTurn } from '../../services/load/turn.ts'

const log = logger('load')
const CALL_MS = 3000

async function ask(turn: Turn): Promise<boolean> {
  const r = await call('POST', '/v1/load/turns', turn, undefined, { timeoutMs: CALL_MS })
  return r.status !== 200 || rec(r.body).mayStart !== false
}

if (import.meta.main) {
  const [coder, seconds] = process.argv.slice(2)
  try {
    await waitTurn(askedOf(coder, rec(JSON.parse(await text(process.stdin)))), { ask, mostMs: Number(seconds) * 1000 || 0 })
  } catch (err) {
    log.warn('turn not waited for', { id: coder ?? '', err })
  }
}

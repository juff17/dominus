import { text } from 'node:stream/consumers'
import { call } from '../../core/api.ts'
import { rec } from '../../core/json.ts'
import { logger } from '../../core/log.ts'
import { Answer, Ended, type Turn, askedOf, waitTurn } from '../../services/load/turn.ts'

const log = logger('load')
const CALL_MS = 3000

async function ask(turn: Turn): Promise<Answer> {
  try {
    const r = await call('POST', '/v1/load/turns', turn, undefined, { timeoutMs: CALL_MS })
    const mayStart = rec(r.body).mayStart
    if (r.status === 200 && typeof mayStart === 'boolean') return mayStart ? Answer.Yes : Answer.No
    log.warn('turn not answered', { id: turn.id, status: r.status })
  } catch (err) {
    log.warn('turn not asked', { id: turn.id, err })
  }
  return Answer.None
}

if (import.meta.main) {
  const [coder, seconds] = process.argv.slice(2)
  try {
    const { id, how, ms } = await waitTurn(askedOf(coder, rec(JSON.parse(await text(process.stdin)))), { ask, mostMs: Number(seconds) * 1000 || 0 })
    log[how === Ended.Started ? 'debug' : 'warn']('turn ended', { id, how, ms })
  } catch (err) {
    log.warn('turn not waited for', { coder: coder ?? '', err })
  }
}

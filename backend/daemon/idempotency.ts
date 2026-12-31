import { createHash } from 'node:crypto'
import { isRecord } from '../core/json.ts'
import { logger } from '../core/log.ts'
import { Problem, type Reply } from '../server/http.ts'

const log = logger('dominusd')

export const KEEP_MS = 60 * 60_000
const MOST = 2000
const KEY = /^[\x21-\x7e]{1,200}$/

const sha = (b: string | Buffer): string => createHash('sha256').update(b).digest('hex')

type Held = { at: number; body: string; reply: Promise<Reply> }

export type Once = (key: string | string[] | undefined, call: { who: string; method: string; path: string; body: () => Promise<Buffer> }, run: () => Promise<Reply>) => Promise<Reply>

export function idempotency(now: () => number = Date.now): Once {
  const held = new Map<string, Held>()
  const prune = (at: number) => {
    for (const [id, h] of held) {
      if (at - h.at < KEEP_MS && held.size <= MOST) break
      held.delete(id)
    }
  }
  return async (key, { who, method, path, body }, run) => {
    if (key === undefined || method === 'GET') return run()
    if (typeof key !== 'string' || !KEY.test(key)) throw new Problem(400, 'invalid', 'Idempotency-Key must be 1 to 200 printable characters')
    const at = now()
    prune(at)
    const id = sha(`${sha(who)}\0${method}\0${path}\0${key}`)
    const bodyHash = sha(await body())
    const was = held.get(id)
    if (was) {
      if (was.body !== bodyHash) throw new Problem(422, 'idempotency-mismatch', 'This Idempotency-Key was sent with another body')
      log.info('request repeated', { method, path })
      return was.reply
    }
    const reply = run()
    held.set(id, { at, body: bodyHash, reply })
    const forget = () => {
      if (held.get(id)?.reply === reply) held.delete(id)
    }
    reply.then(
      r => {
        if (r.status >= 500 || ('json' in r && isRecord(r.json) && r.json.isOk === false)) forget()
        else if ('outcome' in r && r.outcome)
          r.outcome.then(
            o => {
              if (!o.isOk) forget()
            },
            forget,
          )
      },
      forget,
    )
    return reply
  }
}

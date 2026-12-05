// Idempotency-Key: a client that can't tell whether a change went through
// (its call timed out, the connection dropped) sends it again with the same
// key and gets the first reply, rather than a second agent or monitor. Any
// POST, PATCH or DELETE may carry one. Replies are kept for an hour, by the
// caller's token, method, path and key; a repeat while the first still runs
// waits for its reply. The same key with another body can't be the same
// request and is refused (422). Only a reply that went through is kept: a
// problem dominusd threw, a 5xx, or an action that answered isOk false
// isn't, so asking again (once its cause is fixed) tries again. A 202's
// action that ends isOk false is let go then, as its result comes.

import { createHash } from 'node:crypto'
import { isRecord } from '../core/json.ts'
import { logger } from '../core/log.ts'
import { Problem, type Reply } from './http.ts'

const log = logger('dominusd')

export const KEEP_MS = 60 * 60_000
// The most kept at once; the oldest go first.
const MOST = 2000
// A key is an opaque string the client made, such as a UUID.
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
      // Only this reply's: a later request may hold the key by now.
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

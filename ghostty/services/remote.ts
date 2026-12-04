// A client's actions through dominusd's API, read back as the same Result
// the services return in process, so a screen that moved onto the API keeps
// its footer as it was.

import { type ApiReply, call, ensureApi } from '../core/api.ts'
import { errorMessage, logger } from '../core/log.ts'
import { t } from '../core/text.ts'
import { type Result, type Tone, bad, ok } from './result.ts'

const log = logger('client')

// What a client calls dominusd through, so a test can hand it a fake.
export type Caller = {
  call: (method: string, path: string, body?: unknown) => Promise<ApiReply>
  // Starts dominusd when nothing answers; false when it still doesn't.
  ensure: () => Promise<boolean>
}

export const apiCaller = (): Caller => ({ call: (m, p, b) => call(m, p, b), ensure: () => ensureApi() })

const TONES = new Set<Tone>(['ok', 'warn', 'bad', 'info'])

const fields = (body: unknown): Record<string, unknown> => (typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {})

// One call. A problem reads as bad with its detail or title and its type as
// the code; a dominusd that won't start, or a call that fails, as bad with
// why. An ActionResult body keeps its own isOk, tone and message; any other
// body is `data` on an ok with nothing to say.
export async function request<T = unknown>(c: Caller, method: string, path: string, body?: unknown): Promise<Result<T>> {
  if (!(await c.ensure())) {
    log.debug('api call skipped', { cmd: [method, path], err: 'dominusd down' })
    return bad(t('api.down'), 'down') as Result<T>
  }
  let r: ApiReply
  try {
    r = await c.call(method, path, body)
  } catch (err) {
    log.warn('api call failed', { cmd: [method, path], err: errorMessage(err) })
    return bad(errorMessage(err), 'unreachable') as Result<T>
  }
  const b = fields(r.body)
  if (r.status >= 400) {
    const said = String(b.detail || b.title || t('api.status', { status: r.status }))
    log.warn('api call refused', { cmd: [method, path], status: r.status, err: said })
    return bad(said, typeof b.type === 'string' ? b.type : undefined) as Result<T>
  }
  if (typeof b.isOk === 'boolean') {
    const tone = TONES.has(b.tone as Tone) ? (b.tone as Tone) : b.isOk ? 'ok' : 'bad'
    return { isOk: b.isOk, tone, message: String(b.message ?? ''), data: r.body as T } as Result<T>
  }
  return { ...ok(''), ...(r.body !== '' ? { data: r.body as T } : {}) } as Result<T>
}

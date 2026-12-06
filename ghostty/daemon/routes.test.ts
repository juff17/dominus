// dominusd's routes as a Caller, in this process: a client's tests can run
// against the real handlers, with the world those handlers were given, and
// no socket. It answers as dominusd's request handler does, for a caller
// with every scope.

import type { ApiReply } from '../core/api.ts'
import type { Caller } from '../services/remote.ts'
import { SCOPES } from './auth.ts'
import { Problem, type Reply, type Route, matchRoute, problemReply } from './http.ts'

const bodyOf = (r: Reply): unknown => ('json' in r ? r.json : 'bytes' in r ? r.bytes.toString('utf8') : '')

export function routesCaller(routes: readonly Route[], asked: string[] = []): Caller {
  return {
    ensure: async () => true,
    call: async (method, path, body): Promise<ApiReply> => {
      const url = new URL(path, 'http://dominusd')
      asked.push(`${method} ${url.pathname}${url.search}`)
      try {
        const { route: r, params } = matchRoute(routes, method, url.pathname)
        const reply = await r.handler({
          method,
          path: url.pathname,
          query: url.searchParams,
          params,
          headers: {},
          body: async () => body ?? {},
          raw: async () => Buffer.from(JSON.stringify(body ?? {})),
          scopes: new Set(SCOPES),
          caller: null,
        })
        return { status: reply.status, body: bodyOf(reply) }
      } catch (err) {
        const p = err instanceof Problem ? err : new Problem(500, 'internal', 'Something went wrong', err instanceof Error ? err.message : String(err))
        const reply = problemReply(p)
        return { status: reply.status, body: bodyOf(reply) }
      }
    },
  }
}

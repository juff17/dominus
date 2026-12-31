import type * as z from 'zod'
import type { Answer, Api, Body, Endpoint, Query } from '../services/endpoint.ts'
import { Problem, type Reply, type Request, type Route, objectBody, ok, route } from './http.ts'

const MOST_ERRORS = 10
const NOUN: Record<string, string> = { boolean: 'true or false', array: 'a list', object: 'an object', number: 'a number', int: 'a whole number' }

const fieldOf = (path: readonly PropertyKey[]): string => path.map((p, i) => (typeof p === 'number' ? `[${p}]` : `${i ? '.' : ''}${String(p)}`)).join('')

function words(i: z.core.$ZodRawIssue): string {
  const field = fieldOf(i.path ?? [])
  if (i.code === 'invalid_type') return i.input === undefined ? `${field} is required` : `${field} must be ${NOUN[i.expected] ?? `a ${i.expected}`}`
  if (i.code === 'invalid_value') return `${field} must be one of ${i.values.join(', ')}`
  if (i.code === 'too_small') return i.origin === 'number' || i.origin === 'int' ? `${field} must be ${i.minimum} or more` : `${field} must not be empty`
  if (i.code === 'too_big') return `${field} must be ${i.maximum} at most`
  return i.code === 'invalid_format' ? `${field} must not be empty` : `${field} is not valid`
}

function read<S extends z.ZodObject>(schema: S, given: Record<string, unknown>): z.output<S> {
  const said = Object.entries(given).filter(([k, v]) => v !== null || (Object.hasOwn(schema.shape, k) && schema.shape[k].safeParse(null).success))
  const r = schema.safeParse(Object.fromEntries(said), { error: words })
  if (r.success) return r.data
  const errors = r.error.issues.slice(0, MOST_ERRORS).map(i => ({ field: fieldOf(i.path), message: i.message }))
  throw new Problem(422, 'invalid', errors[0].message, '', errors)
}

type Asked<E extends Endpoint> = {
  req: Request
  body: Body<E>
  query: Query<E>
  answer: <S extends keyof E['replies'] & number>(status: S, json: Answer<E['replies'][S]>) => Reply
}

export const serving =
  <A extends Api>(api: A) =>
  <K extends keyof A & string>(name: K, handler: (asked: Asked<A[K]>) => Promise<Reply> | Reply): Route => {
    const e: Endpoint = api[name]
    const [method, path] = name.split(' ')
    return route(method, path, e.scope, async req => {
      const query = e.query ? read(e.query, Object.fromEntries([...req.query].reverse())) : {}
      const body = e.body && read(e.body, objectBody(await req.body()))
      return handler({ req, query, body, answer: (status, json) => ok(json, status) } as Asked<A[K]>)
    })
  }

import * as z from 'zod'
import type { Agent } from '../agents/classify.ts'
import type { Answer, Api, Body, Endpoint, Given, InPath, Query } from './endpoint.ts'
import { neededCaller } from './caller.ts'
import { ACTION_FAILED, Problem, type Reply, type Request, type Route, isObj, objectBody, ok, route } from './http.ts'

const MOST_ERRORS = 10
const NOUN: Record<string, string> = { boolean: 'true or false', array: 'a list', object: 'an object', record: 'an object', number: 'a number', int: 'a whole number' }

const fieldOf = (path: readonly PropertyKey[]): string => path.map((p, i) => (typeof p === 'number' ? `[${p}]` : `${i ? '.' : ''}${String(p)}`)).join('')

function tooBig(field: string, i: { origin: string; maximum: number | bigint; input?: unknown }): string {
  if (i.origin === 'string') return `${field} is at most ${i.maximum} characters, and this is ${String(i.input).length}: make it shorter`
  return i.origin === 'array' ? `${field} holds ${i.maximum} at most` : `${field} must be ${i.maximum} at most`
}

const kindsOf = (union: unknown): string[] =>
  union instanceof z.ZodDiscriminatedUnion ? union.def.options.flatMap(o => (o instanceof z.ZodObject ? [...(o.shape[union.def.discriminator]._zod.values ?? [])].map(String) : [])) : []

function words(i: z.core.$ZodRawIssue): string {
  const field = fieldOf(i.path ?? [])
  if (i.code === 'invalid_type') return i.input === undefined ? `${field} is required` : `${field} must be ${NOUN[i.expected] ?? `a ${i.expected}`}`
  if (i.code === 'invalid_value') return i.input === undefined ? `${field} is required` : `${field} must be one of ${i.values.join(', ')}`
  if (i.code === 'invalid_union' && typeof i.discriminator === 'string') return isObj(i.input) && i.input[i.discriminator] === undefined ? `${field} is required` : `${field} must be one of ${kindsOf(i.inst).join(', ')}`
  if (i.code === 'too_small') return i.origin === 'number' || i.origin === 'int' ? `${field} must be ${i.minimum} or more` : `${field} must not be empty`
  if (i.code === 'too_big') return tooBig(field, i)
  if (i.code === 'unrecognized_keys') return `${i.keys[0]} is not a field here`
  return i.code === 'invalid_format' && i.pattern === '/\\S/' ? `${field} must not be empty` : `${field} is not valid`
}

const takesNull = (schema: z.core.$ZodType): boolean => z.safeParse(schema, null).success

function within(schema: z.core.$ZodType): z.core.$ZodType {
  if (schema instanceof z.ZodOptional || schema instanceof z.ZodNullable || schema instanceof z.ZodDefault) return within(schema.def.innerType)
  return schema
}

function kindOf(s: z.ZodDiscriminatedUnion, given: Record<string, unknown>): z.core.$ZodType | undefined {
  const { discriminator, options } = s.def
  return options.find(o => o instanceof z.ZodObject && z.safeParse(o.shape[discriminator], given[discriminator]).success)
}

function withoutNulls(schema: z.core.$ZodType, given: unknown): unknown {
  const s = within(schema)
  if (s instanceof z.ZodDiscriminatedUnion && isObj(given)) {
    const kind = kindOf(s, given)
    return kind ? withoutNulls(kind, given) : given
  }
  if (s instanceof z.ZodArray && Array.isArray(given)) return given.map(v => withoutNulls(s.def.element, v))
  if (!(s instanceof z.ZodObject) || !isObj(given)) return given
  const shape: z.core.$ZodShape = s.shape
  const has = (k: string): boolean => Object.hasOwn(shape, k)
  return Object.fromEntries(Object.entries(given).filter(([k, v]) => v !== null || (has(k) ? takesNull(shape[k]) : !(s.def.catchall instanceof z.ZodNever))).map(([k, v]) => [k, has(k) ? withoutNulls(shape[k], v) : v]))
}

function read<S extends z.ZodType>(schema: S, given: Record<string, unknown>, isExact = false): z.output<S> {
  const r = schema.safeParse(isExact ? given : withoutNulls(schema, given), { error: words })
  if (r.success) return r.data
  const errors = r.error.issues.slice(0, MOST_ERRORS).map(i => ({ field: fieldOf(i.code === 'unrecognized_keys' ? [...i.path, i.keys[0]] : i.path), message: i.message }))
  throw new Problem(422, 'invalid', errors[0].message, '', errors)
}

function queryOf(schema: z.ZodObject, given: URLSearchParams, isExact = false): Record<string, unknown> {
  const known = Object.entries(schema.shape).flatMap(([k, s]) => (given.has(k) ? [[k, within(s) instanceof z.ZodArray ? given.getAll(k) : given.get(k)]] : []))
  const others = isExact ? [...given].filter(([k]) => k !== 'wait' && !Object.hasOwn(schema.shape, k)) : []
  return Object.fromEntries([...known, ...others])
}

type CallerOf<E> = E extends { scope: 'propose' } ? Agent : Agent | null
export type Asked<E, K = string> = {
  params: Readonly<Record<InPath<K>, string>>
  query: Query<E>
  body: Body<E>
  bytes: Buffer
  type: string
  caller: CallerOf<E>
  isWaiting: boolean
}
type Served<E extends Endpoint, K> = Asked<E, K> & { answer: <S extends keyof E['replies'] & number>(status: S, json: Given<Answer<E['replies'][S]>>, headers?: Record<string, string>) => Reply }

const typeOf = (req: Request): string => String(req.headers['content-type'] ?? '').split(';')[0].trim()

async function askedOf(e: Endpoint, req: Request): Promise<Asked<Endpoint>> {
  const caller = neededCaller(e.scope, req.caller)
  const query = e.query ? read(e.query, queryOf(e.query, req.query, e.isExact), e.isExact) : {}
  const body = e.body && read(e.body, objectBody(await req.body()), e.isExact)
  const bytes = e.takes ? await req.raw() : Buffer.alloc(0)
  return { params: req.params, query, body: body as never, bytes, type: e.takes ? typeOf(req) : '', caller: caller as never, isWaiting: req.query.get('wait') === 'true' }
}

function failed(e: Endpoint, reply: Reply): Reply {
  if (!e.failsWith || !('json' in reply) || !isObj(reply.json) || reply.json.isOk !== false) return reply
  throw new Problem(e.failsWith, ACTION_FAILED, String(reply.json.message || 'It didn’t work'))
}

export const servingRaw =
  <A extends Api>(api: A) =>
  <K extends keyof A & string>(name: K, handler: (asked: Served<A[K], K>, req: Request) => Promise<Reply> | Reply): Route => {
    const e: Endpoint = api[name]
    const [method, path] = name.split(' ')
    return route(method, path, e.scope, async req => {
      const asked = await askedOf(e, req)
      const answer = (status: number, json: unknown, headers?: Record<string, string>): Reply => ({ ...ok(json, status), ...(headers ? { headers } : {}) })
      const reply = await handler({ ...asked, answer } as never, req)
      return req.isOldAddress ? reply : failed(e, reply)
    })
  }

export const serving =
  <A extends Api>(api: A) =>
  <K extends keyof A & string>(name: K, handler: (asked: Served<A[K], K>) => Promise<Reply> | Reply): Route =>
    servingRaw(api)(name, asked => handler(asked))

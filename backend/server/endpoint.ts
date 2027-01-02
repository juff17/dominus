import * as z from 'zod'
import type { Image } from '../core/images.ts'
import type { DependsOn } from './topics.ts'

type Reply = { says: string; schema?: z.ZodType; ref?: string; types?: readonly string[]; events?: Readonly<Record<string, z.ZodType>>; location?: string }
export type Endpoint = {
  id: string
  scope: 'read' | 'act' | 'propose' | 'spawn' | 'approve' | 'admin' | 'local' | 'public'
  tag: string
  summary: string
  description?: string
  params?: Readonly<Record<string, string>>
  query?: z.ZodObject
  body?: z.ZodType
  takes?: readonly string[]
  replies: Readonly<Record<number, Reply>>
  refuses?: readonly number[]
  dependsOn?: readonly DependsOn[]
  failsWith?: number
  isExact?: true
  useInstead?: string
}
export type Api = Readonly<Record<string, Endpoint>>

export const RESULT = { says: 'How it went, in words the user can read', ref: 'Result' } as const satisfies Reply
export const ACCEPTED = { says: 'Started; the result comes as an actionResult event', ref: 'Accepted' } as const satisfies Reply

export type Body<E> = E extends { body: infer S extends z.ZodType } ? z.output<S> : never
export type Sent<E> = E extends { body: infer S extends z.ZodType } ? z.input<S> : never
export type Query<E> = E extends { query: infer S extends z.ZodType } ? z.output<S> : Record<never, never>
type Fields<E> = E extends { query: z.ZodObject<infer S> } ? S : Record<never, never>
type Free<S> = { [K in keyof S]: S[K] extends z.ZodType ? (undefined extends z.input<S[K]> ? K : never) : never }[keyof S]
export type Asking<E> = { [K in Free<Fields<E>>]?: z.output<Extract<Fields<E>[K], z.ZodType>> } & { [K in Exclude<keyof Fields<E>, Free<Fields<E>>>]: z.output<Extract<Fields<E>[K], z.ZodType>> }
export type InPath<P> = P extends `${string}{${infer K}}${infer Rest}` ? K | InPath<Rest> : never
type ResultBody = { isOk: boolean; message: string; tone?: string; name?: string; jobId?: string; isHeld?: boolean }
export type Given<T> = T extends readonly (infer U)[] ? readonly Given<U>[] : T extends object ? { readonly [K in keyof T]: Given<T[K]> } : T
export type Answer<R> = R extends { schema: infer S extends z.ZodType } ? z.output<S> : R extends { ref: 'Result' } ? ResultBody : unknown

export const flag = (or: boolean) => z.preprocess(v => (v === 'true' ? true : v === 'false' ? false : v), z.boolean().default(or))
const digits = (v: unknown): unknown => (typeof v === 'string' && /^\d{1,15}$/.test(v) ? Number(v) : v)
export const whole = (or: number, most: number) => z.preprocess(digits, z.int().min(1).max(most).default(or))
export const from0 = z.preprocess(digits, z.int().min(0).optional())
export const filled = z.string().regex(/\S/)
export const image: z.ZodType<Image> = z.object({ n: z.int().min(1).describe('The [Image #n] the text names'), path: z.string().min(1) }).meta({ id: 'Image' })

const SAFE = new Set([Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER])

export function jsonSchema(schema: z.ZodType, io: 'input' | 'output' = 'input'): Record<string, unknown> {
  const { $schema: _, ...rest } = z.toJSONSchema(schema, {
    io,
    override: ({ zodSchema, jsonSchema: s }) => {
      const flagged = (zodSchema._zod.def.checks ?? []).map(c => Object.entries(c._zod.def).find(([k]) => k === 'pattern')?.[1]).find((p): p is RegExp => p instanceof RegExp && p.flags !== '')
      if (flagged) throw new Error(`The pattern ${flagged} has a flag, which JSON Schema can’t hold. Write it without one`)
      if (typeof s.minimum === 'number' && SAFE.has(s.minimum)) delete s.minimum
      if (typeof s.maximum === 'number' && SAFE.has(s.maximum)) delete s.maximum
    },
  })
  return rest
}

import * as z from 'zod'
import type { Image } from '../core/images.ts'

type Reply = { says: string; schema?: z.ZodType; ref?: string }
export type Endpoint = {
  id: string
  scope: 'read' | 'act' | 'propose' | 'spawn' | 'approve' | 'admin' | 'local'
  tag: string
  summary: string
  params?: Readonly<Record<string, string>>
  query?: z.ZodObject
  body?: z.ZodObject
  replies: Readonly<Record<number, Reply>>
  refuses?: readonly number[]
}
export type Api = Readonly<Record<string, Endpoint>>

export const RESULT = { says: 'How it went, in words the user can read', ref: 'Result' } as const satisfies Reply
export const ACCEPTED = { says: 'Started; the result comes as an actionResult event', ref: 'Accepted' } as const satisfies Reply

export type Body<E> = E extends { body: infer S extends z.ZodType } ? z.output<S> : never
export type Query<E> = E extends { query: infer S extends z.ZodType } ? z.output<S> : Record<never, never>
type Fields<E> = E extends { query: z.ZodObject<infer S> } ? S : Record<never, never>
type Free<S> = { [K in keyof S]: S[K] extends z.ZodType ? (undefined extends z.input<S[K]> ? K : never) : never }[keyof S]
export type Asking<E> = { [K in Free<Fields<E>>]?: z.output<Extract<Fields<E>[K], z.ZodType>> } & { [K in Exclude<keyof Fields<E>, Free<Fields<E>>>]: z.output<Extract<Fields<E>[K], z.ZodType>> }
export type Answer<R> = R extends { schema: infer S extends z.ZodType } ? z.output<S> : unknown

export const flag = (or: boolean) => z.preprocess(v => (v === 'true' ? true : v === 'false' ? false : v), z.boolean().default(or))
export const filled = z.string().regex(/\S/)
export const image: z.ZodType<Image> = z.object({ n: z.int().min(1).describe('The [Image #n] the text names'), path: z.string().min(1) }).meta({ id: 'Image' })

export function jsonSchema(schema: z.ZodType, io: 'input' | 'output' = 'input'): Record<string, unknown> {
  const { $schema: _, ...rest } = z.toJSONSchema(schema, { io })
  return rest
}

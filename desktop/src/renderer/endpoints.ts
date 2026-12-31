import type { Answer, Asking, Body } from '../../../backend/server/endpoint.ts'
import type { CHAT_API } from '../../../backend/services/chat/api.ts'
import type { TODO_API } from '../../../backend/services/workspace/todos/api.ts'
import { type Reply, act, call, enc, useApi } from './api.ts'

type Served = typeof CHAT_API & typeof TODO_API
export type Name = keyof Served
type Getter = Extract<Name, `GET ${string}`>
type InPath<P> = P extends `${string}{${infer K}}${infer Rest}` ? K | InPath<Rest> : never
type Params<K extends Name> = { [P in InPath<K>]: string } & Asking<Served[K]>
type Given<K extends Name> = keyof Params<K> extends never ? Record<string, never> : Params<K>
type Rest<K extends Name> = [Body<Served[K]>] extends [never] ? [] : [body: Body<Served[K]>]
type Asked<K extends Name> = Rest<K> extends [] ? (Record<never, never> extends Params<K> ? [given?: Given<K>] : [given: Given<K>]) : [given: Given<K>, ...Rest<K>]
type Replies<K extends Name> = Served[K]['replies']
export type Got<K extends Name> = Answer<Replies<K>[keyof Replies<K>]>

function split(name: Name, given: Readonly<Record<string, unknown>> = {}): [method: string, url: string] {
  const [method, path] = name.split(' ')
  const query = new URLSearchParams()
  for (const [k, v] of Object.entries(given)) if (v !== undefined && !path.includes(`{${k}}`)) query.set(k, String(v))
  return [method, `${path.replace(/\{(\w+)\}/g, (_, k: string) => enc(String(given[k])))}${query.size ? `?${query}` : ''}`]
}

export const send = <K extends Name>(name: K, ...[given, body]: Asked<K>): Promise<Reply<Got<K>>> => call<Got<K>>(...split(name, given), body)
export const actOn = <K extends Name>(name: K, ...[given, body]: Asked<K>): ReturnType<typeof act> => act(...split(name, given), body)
export const urlOf = <K extends Getter>(name: K, ...[given]: Asked<K>): string => split(name, given)[1]
export const useGot = <K extends Getter>(name: K, ...asked: Asked<K>): ReturnType<typeof useApi<Got<K>>> => useApi<Got<K>>(urlOf(name, ...asked))

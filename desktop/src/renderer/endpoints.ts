import { type Acted, First, type IdempotencyKey, type Reply, type Result, act, useApi } from './api.ts'
import { type Asked, type Ended, type Getter, type Got, type Name, split, urlOf } from './request.ts'

export { type Got, send, sendWaiting, upload, urlOf } from './request.ts'

export const actOn = <K extends Name>(name: K, ...[given, body]: Asked<K>): Promise<Acted<Ended<K>>> => act<Ended<K>>(...split(name, given), body)
export const actTelling = <K extends Name>(tell: (r: Result, reply: Reply) => void, name: K, ...[given, body]: Asked<K>): Promise<Acted<Ended<K>>> => act<Ended<K>>(...split(name, given), body, undefined, tell)
export const actOnce = <K extends Name>(once: IdempotencyKey, name: K, ...[given, body]: Asked<K>): Promise<Acted<Ended<K>>> => act<Ended<K>>(...split(name, given), body, once)
export const useGot = <K extends Getter>(name: K, ...asked: Asked<K>): ReturnType<typeof useApi<Got<K>>> => useApi<Got<K>>(urlOf(name, ...asked))
export const useGotOn = <K extends Getter>(deps: unknown[], isWanted: unknown, name: K, ...asked: Asked<K>): ReturnType<typeof useApi<Got<K>>> => useApi<Got<K>>(isWanted ? urlOf(name, ...asked) : null, deps)
export const useGotIf = <K extends Getter>(isWanted: unknown, name: K, ...asked: Asked<K>): ReturnType<typeof useApi<Got<K>>> => useApi<Got<K>>(isWanted ? urlOf(name, ...asked) : null)
export const useGotLast = <K extends Getter>(name: K, ...asked: Asked<K>): ReturnType<typeof useApi<Got<K>>> => useApi<Got<K>>(urlOf(name, ...asked), [], First.Last)
export const useGotCurrent = <K extends Getter>(name: K, ...asked: Asked<K>): ReturnType<typeof useApi<Got<K>>> => useApi<Got<K>>(urlOf(name, ...asked), [], First.Current)
export const useGotFirst = <K extends Getter>(first: First, isWanted: unknown, name: K, ...asked: Asked<K>): ReturnType<typeof useApi<Got<K>>> => useApi<Got<K>>(isWanted ? urlOf(name, ...asked) : null, [], first)
export const useSettings = (): ReturnType<typeof useApi<Got<'GET /v1/settings'>>> => useApi<Got<'GET /v1/settings'>>(urlOf('GET /v1/settings'), [], First.Once)

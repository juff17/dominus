import { join } from 'node:path'
import { type ApiEvent, type ApiReply, WAIT_MS, call as apiCall, events, waits } from '../../../backend/core/api.ts'
import { file } from '../../../backend/core/contract.ts'
import { StartedBy, ensureApi } from '../../../backend/core/start.ts'

export type Reply = ApiReply

const socketPath = (): string => file('api')
const dominusd = (): string => join(process.env.DOMINUS_REPO ?? join(import.meta.dirname, '..', '..'), 'backend', 'bin', 'dominusd')
const START_MS = 8000

export const call = (method: string, path: string, body?: unknown, raw?: { bytes: Uint8Array; type: string }, key?: string): Promise<Reply> =>
  apiCall(method, path, body, socketPath(), { raw, timeoutMs: waits(path) ? WAIT_MS : 60_000, ...(key ? { key } : {}) })

export const follow = (onEvent: (e: ApiEvent) => void, path?: string): (() => void) => events(onEvent, socketPath(), { ...(path ? { path } : {}), ensure: at => ensureApi(StartedBy.App, { socketPath: at, waitMs: START_MS, dominusd: dominusd() }) })

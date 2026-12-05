// dominusd's API from Electron's main process: the client every other
// Dominus client uses (ghostty/core/api.ts). Bundled into dist/, the app
// can't find bin/dominusd the way paths.ts does, so it names it here, and
// gives uploads longer than a click's call to land.

import { join } from 'node:path'
import { type ApiEvent, type ApiReply, WAIT_MS, call as apiCall, ensureApi, events, waits } from '../../../ghostty/core/api.ts'
import { file } from '../../../ghostty/core/contract.ts'

export type Reply = ApiReply

const socketPath = (): string => file('api')
// The repo the app was built in: desktop/dist/main.js is two folders down.
const dominusd = (): string => join(process.env.DOMINUS_REPO ?? join(import.meta.dirname, '..', '..'), 'ghostty', 'bin', 'dominusd')
// dominusd takes longer to start beside a starting Electron.
const START_MS = 8000

// A click's action waits for its result (?wait=true): an approval can take
// minutes, and is given them.
export const call = (method: string, path: string, body?: unknown, raw?: { bytes: Uint8Array; type: string }, key?: string): Promise<Reply> =>
  apiCall(method, path, body, socketPath(), { raw, timeoutMs: waits(path) ? WAIT_MS : 60_000, ...(key ? { key } : {}) })

// Follows /v1/events for as long as the app runs, starting dominusd when it
// went away.
export const follow = (onEvent: (e: ApiEvent) => void): (() => void) => events(onEvent, socketPath(), s => ensureApi(s, START_MS, dominusd()))

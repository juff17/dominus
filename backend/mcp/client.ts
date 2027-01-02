import { createHash, randomUUID } from 'node:crypto'
import { type ApiReply, call, cantConnect } from '../core/api.ts'
import { file } from '../core/contract.ts'
import { errorMessage } from '../core/log.ts'
import { StartedBy, ensureApi } from '../core/start.ts'
import { authHeader } from '../core/token.ts'

export type Api = { call: (method: string, path: string, body?: unknown) => Promise<ApiReply> }

export class Unreachable extends Error {}

const PROPOSE_MS = 5 * 60_000
const ASK_AGAIN_MS = 10 * 60_000
const unanswered = new Map<string, { key: string; at: number }>()

function keyOf(id: string): string {
  const now = performance.now()
  for (const [old, { at }] of unanswered) if (now - at > ASK_AGAIN_MS) unanswered.delete(old)
  const key = unanswered.get(id)?.key ?? randomUUID()
  unanswered.set(id, { key, at: now })
  return key
}

async function proposed(id: string, ask: (key: string) => Promise<ApiReply>): Promise<ApiReply> {
  const key = keyOf(id)
  try {
    const r = await ask(key)
    unanswered.delete(id)
    return r
  } catch (err) {
    if (cantConnect(err)) throw err
    unanswered.set(id, { key, at: performance.now() })
    throw new Error(`${errorMessage(err)}. The proposal may still be made: call this again with the same arguments, and you get its answer instead of a second proposal`, { cause: err })
  }
}

export function mcpApi(caller: number, socketPath = file('api'), tokenFile = file('mcpToken'), isUp: () => Promise<boolean> = () => ensureApi(StartedBy.Agent, { socketPath }), proposeMs = PROPOSE_MS): Api {
  const headers = () => ({ ...authHeader(tokenFile), 'dominus-caller': String(caller) })
  return {
    call: async (method, path, body) => {
      if (!(await isUp())) throw new Unreachable('dominusd is not running and could not be started')
      try {
        if (method !== 'POST' || path !== '/v1/proposals') return await call(method, path, body, socketPath, { headers })
        const id = createHash('sha256').update(JSON.stringify([caller, socketPath, body])).digest('hex')
        return await proposed(id, key => call(method, path, body, socketPath, { headers, key, timeoutMs: proposeMs }))
      } catch (err) {
        throw new Unreachable(`dominusd did not answer: ${errorMessage(err)}`)
      }
    },
  }
}

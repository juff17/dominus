// dominusd as the MCP server calls it: with mcp.token, read again for each
// call so the server outlives a dominusd restart, and the caller's pid in
// Dominus-Caller. dominusd is started when nothing answers, as every client
// starts it (core/api.ts ensureApi).

import { type ApiReply, call, ensureApi } from '../core/api.ts'
import { file } from '../core/contract.ts'
import { authHeader } from '../core/token.ts'

export type Api = { call: (method: string, path: string, body?: unknown) => Promise<ApiReply> }

// Thrown when dominusd can't be reached at all, so a tool says so rather
// than the server stopping.
export class Unreachable extends Error {}

export function mcpApi(caller: number, socketPath = file('api'), tokenFile = file('mcpToken')): Api {
  const headers = () => ({ ...authHeader(tokenFile), 'dominus-caller': String(caller) })
  return {
    call: async (method, path, body) => {
      if (!(await ensureApi(socketPath))) throw new Unreachable('dominusd is not running and could not be started')
      try {
        return await call(method, path, body, socketPath, { headers })
      } catch (err) {
        throw new Unreachable(`dominusd did not answer: ${err instanceof Error ? err.message : String(err)}`)
      }
    },
  }
}

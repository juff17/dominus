import { type ApiReply, call } from '../core/api.ts'
import { file } from '../core/contract.ts'
import { StartedBy, ensureApi } from '../core/start.ts'
import { authHeader } from '../core/token.ts'

export type Api = { call: (method: string, path: string, body?: unknown) => Promise<ApiReply> }

export class Unreachable extends Error {}

export function mcpApi(caller: number, socketPath = file('api'), tokenFile = file('mcpToken'), isUp: () => Promise<boolean> = () => ensureApi(StartedBy.Agent, { socketPath })): Api {
  const headers = () => ({ ...authHeader(tokenFile), 'dominus-caller': String(caller) })
  return {
    call: async (method, path, body) => {
      if (!(await isUp())) throw new Unreachable('dominusd is not running and could not be started')
      try {
        return await call(method, path, body, socketPath, { headers })
      } catch (err) {
        throw new Unreachable(`dominusd did not answer: ${err instanceof Error ? err.message : String(err)}`)
      }
    },
  }
}

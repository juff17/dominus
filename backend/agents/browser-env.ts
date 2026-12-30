import { randomBytes } from 'node:crypto'
import { BROWSER_SOCKET } from '../core/paths.ts'

export const BROWSER_ENV = 'DOMINUS_BROWSER'
export const BROWSER_ID = /^[0-9a-f]{32}$/

export function browserEnv(id: string = randomBytes(16).toString('hex')): Record<string, string> {
  return { [BROWSER_ENV]: id, PLAYWRIGHT_MCP_CDP_ENDPOINT: `ws+unix://${BROWSER_SOCKET}:/cdp/${id}` }
}

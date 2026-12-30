import { randomBytes } from 'node:crypto'
import { BROWSER_SOCKET, isRunnable } from '../core/paths.ts'

export const BROWSER_ENV = 'DOMINUS_BROWSER'
export const BROWSER_ID = /^[0-9a-f]{32}$/

const PLACES = ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/opt/google/chrome/chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']

export function chromePath(env: NodeJS.ProcessEnv = process.env, runnable: (path: string) => boolean = isRunnable): string | null {
  if (env.DOMINUS_CHROME) return env.DOMINUS_CHROME
  return PLACES.find(runnable) ?? null
}

export function browserEnv(id: string = randomBytes(16).toString('hex')): Record<string, string> {
  return { [BROWSER_ENV]: id, PLAYWRIGHT_MCP_CDP_ENDPOINT: `ws+unix://${BROWSER_SOCKET}:/cdp/${id}` }
}

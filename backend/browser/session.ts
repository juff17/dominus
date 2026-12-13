import { readFileSync, readdirSync } from 'node:fs'
import type { LaunchSpec } from '../agents/launch.ts'
import { logger } from '../core/log.ts'
import { load as settings } from '../settings/settings.ts'
import { alivePid } from '../core/procfs.ts'
import { findChromium } from './chromium.ts'
import { type Host, isSocket, readRecord, startHost } from './host.ts'
import { SOCKETS, endpointOf, idOfSocket, newBrowserId, recordOf, socketOf } from './paths.ts'

export const SOCKET_ENV = 'DOMINUS_BROWSER_SOCKET'
export const ENDPOINT_ENV = 'PLAYWRIGHT_MCP_CDP_ENDPOINT'

const log = logger('browser')

export const browserEnv = (socket: string): Record<string, string> => ({ [SOCKET_ENV]: socket, [ENDPOINT_ENV]: endpointOf(socket) })

export const newSessionBrowser = (isOn: () => boolean = () => settings()['browser.session'], hasChromium: () => boolean = () => findChromium() !== null): string | undefined =>
  isOn() && hasChromium() ? socketOf(newBrowserId()) : undefined

export function withBrowser<S extends LaunchSpec>(spec: S, choose?: () => string | undefined): S {
  if (spec.kind === 'monitor' || spec.browser || !choose) return spec
  const browser = choose()
  return browser ? { ...spec, browser } : spec
}

export async function sessionBrowser(env: Record<string, string | undefined>, caller: number): Promise<Host | null> {
  const socket = env[SOCKET_ENV]
  if (!socket) return null
  const id = idOfSocket(socket)
  if (!id) {
    log.error('browser socket refused', { path: socket })
    return null
  }
  try {
    return await startHost({ id, caller })
  } catch (err) {
    log.error('browser host not started', { id, err })
    return null
  }
}

export type Found = { id: string; socket: string }

export function browserFor(pid: number, sockets = SOCKETS(), alive: (pid: number) => boolean = alivePid): Found | null {
  if (!pid) return null
  let names: string[] = []
  try {
    names = readdirSync(sockets)
  } catch {
    return null
  }
  const found: (Found & { at: number })[] = []
  for (const name of names.filter(n => n.endsWith('.json'))) {
    const id = name.slice(0, -5)
    let text = ''
    try {
      text = readFileSync(recordOf(id, sockets), 'utf8')
    } catch (err) {
      log.debug('browser record unreadable', { id, err })
      continue
    }
    const r = readRecord(text)
    const socket = socketOf(id, sockets)
    if (!r || r.id !== id || r.caller !== pid || r.socket !== socket || !alive(r.host) || !isSocket(socket)) continue
    found.push({ id, socket, at: r.at })
  }
  const newest = found.sort((a, b) => b.at - a.at)[0]
  return newest ? { id: newest.id, socket: newest.socket } : null
}

import { randomBytes } from 'node:crypto'
import { basename, dirname, join } from 'node:path'
import { dir } from '../core/contract.ts'

export const SOCKETS = (): string => join(dir('run'), 'browsers')
export const PROFILES = (): string => join(dir('state'), 'browsers')

const ID = /^[0-9a-f]{16}$/

export const newBrowserId = (): string => randomBytes(8).toString('hex')
export const socketOf = (id: string, sockets = SOCKETS()): string => join(sockets, `${id}.sock`)
export const recordOf = (id: string, sockets = SOCKETS()): string => join(sockets, `${id}.json`)
export const profileOf = (id: string, profiles = PROFILES()): string => join(profiles, id)
export const endpointOf = (socket: string): string => `ws+unix://${socket}:/cdp`

export function idOfSocket(socket: string, sockets = SOCKETS()): string | null {
  const id = basename(socket).replace(/\.sock$/, '')
  return dirname(socket) === sockets && socket.endsWith('.sock') && ID.test(id) ? id : null
}

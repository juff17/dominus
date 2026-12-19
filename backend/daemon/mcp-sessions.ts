import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { errCode, logger, warnOnce } from '../core/log.ts'
import { procStart, readStat, statFields } from '../core/procfs.ts'
import { RouteScope } from './auth.ts'
import { CALLER_HEADER, callerPidOf, unknownCaller } from './caller.ts'
import { Problem, type Route, ok, route } from './http.ts'

const log = logger('mcp')
const DEAD = new Set(['Z', 'X'])
const TOKEN = /^Bearer\s+([1-9][0-9]{0,9})\.([0-9]+)\.([\w-]{43})\s*$/i

export type McpSessions = { tokenFor: (pid: number) => string | null; pidOf: (authorization: string | undefined) => number | null; inUse: () => boolean }

export function processStart(pid: number): string | null {
  try {
    const stat = readStat(pid)
    return DEAD.has(statFields(stat)[0]) ? null : procStart(stat)
  } catch (err) {
    if (errCode(err) !== 'ENOENT' && errCode(err) !== 'ESRCH') warnOnce(log, 'process unreadable', err, { id: pid })
    return null
  }
}

export function mcpSessions(startOf: (pid: number) => string | null = processStart): McpSessions {
  const secret = randomBytes(32)
  const open = new Map<number, string>()
  const seal = (pid: number, start: string): Buffer => createHmac('sha256', secret).update(`${pid}.${start}`).digest()
  return {
    tokenFor: pid => {
      const start = startOf(pid)
      if (!start) return null
      open.set(pid, start)
      return `${pid}.${start}.${seal(pid, start).toString('base64url')}`
    },
    pidOf: authorization => {
      const m = TOKEN.exec(authorization ?? '')
      if (!m) return null
      const pid = Number(m[1])
      const given = Buffer.from(m[3], 'base64url')
      const own = seal(pid, m[2])
      if (given.length !== own.length || !timingSafeEqual(given, own)) return null
      return startOf(pid) === m[2] ? pid : null
    },
    inUse: () => {
      for (const [pid, start] of open) if (startOf(pid) !== start) open.delete(pid)
      return open.size > 0
    },
  }
}

export type McpAccess = { sessions: McpSessions; port: () => number | null }

export const mcpSessionRoutes = ({ sessions, port }: McpAccess): Route[] => [
  route('POST', '/v1/mcp/sessions', RouteScope.Read, req => {
    const pid = callerPidOf(req.headers[CALLER_HEADER])
    const open = port()
    if (open === null) throw new Problem(503, 'mcp-port', "The MCP server's port is not open", 'Another program may hold it. Dominus keeps trying')
    const token = sessions.tokenFor(pid)
    if (!token) throw unknownCaller(`No process has pid ${pid}`)
    log.info('session connected', { pid })
    return ok({ token, port: open }, 201)
  }),
]

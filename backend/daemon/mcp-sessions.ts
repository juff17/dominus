import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { num, rec, records, str } from '../core/json.ts'
import { errCode, errorMessage, logger, warnOnce } from '../core/log.ts'
import { procStart, readStat, statFields } from '../core/procfs.ts'
import { readStateFile, writeStateFile } from '../core/state-file.ts'
import { CALLER_HEADER, callerPidOf, unknownCaller } from '../server/caller.ts'
import { Problem, type Route } from '../server/http.ts'
import { servingRaw } from '../server/serve.ts'
import { OWN_API } from './api.ts'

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

function savedIn(path: string): Map<number, string> {
  const saved = records(readStateFile({ file: path, parse: rec, log, unreadable: 'connected sessions unreadable' }).sessions)
  return new Map(saved.flatMap(s => (num(s.pid) > 0 && str(s.start) ? [[num(s.pid), str(s.start)] as const] : [])))
}

function saveIn(path: string, open: ReadonlyMap<number, string>): void {
  try {
    writeStateFile(path, { sessions: [...open].map(([pid, start]) => ({ pid, start })) })
  } catch (err) {
    log.warn('connected sessions not saved', { path, err: errorMessage(err) })
  }
}

export function mcpSessions(startOf: (pid: number) => string | null = processStart, file = ''): McpSessions {
  const secret = randomBytes(32)
  const open = file ? savedIn(file) : new Map<number, string>()
  const seal = (pid: number, start: string): Buffer => createHmac('sha256', secret).update(`${pid}.${start}`).digest()
  return {
    tokenFor: pid => {
      const start = startOf(pid)
      if (!start) return null
      const isNew = open.get(pid) !== start
      open.set(pid, start)
      if (file && isNew) saveIn(file, open)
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
  servingRaw(OWN_API)('POST /v1/mcp/sessions', ({ answer }, req) => {
    const pid = callerPidOf(req.headers[CALLER_HEADER])
    const open = port()
    if (open === null) throw new Problem(503, 'mcp-port', 'The MCP server’s port is not open', 'Another program may hold it. Dominus keeps trying')
    const token = sessions.tokenFor(pid)
    if (!token) throw unknownCaller(`No process has pid ${pid}`)
    log.info('session connected', { pid })
    return answer(201, { token, port: open })
  }),
]

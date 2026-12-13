import { type ClientRequest, request } from 'node:http'
import { idOfSocket } from '../../../backend/browser/paths.ts'
import { errorMessage, logger } from '../../../backend/core/log.ts'
import { call } from './api.ts'

const log = logger('desktop')
const INPUT_MS = 5000

export type Sink = { event: (id: string, e: unknown) => void; end: (id: string, why: string) => void }

const open = new Map<string, { socket: string; req: ClientRequest }>()
const asked = new Map<string, number>()
let asks = 0

function problemOf(body: unknown): string {
  const b = body as { title?: unknown; detail?: unknown } | null
  return String(b?.title ?? b?.detail ?? 'dominusd did not answer')
}

export async function watch(id: string, agentId: string, sink: Sink): Promise<string> {
  close(id)
  const mine = ++asks
  asked.set(id, mine)
  const r = await call('GET', `/v1/agents/${encodeURIComponent(agentId)}/browser`)
  if (asked.get(id) !== mine) return ''
  if (r.status !== 200) return problemOf(r.body)
  const socket = (r.body as { socket?: unknown }).socket
  if (typeof socket !== 'string' || !idOfSocket(socket)) {
    log.warn('browser socket refused', { id: agentId, path: String(socket) })
    return 'dominusd named a socket outside the browsers folder'
  }
  const ended = (why: string) => {
    if (open.get(id)?.req !== req) return
    open.delete(id)
    sink.end(id, why)
  }
  const req = request({ socketPath: socket, path: '/view' }, res => {
    let rest = ''
    res.setEncoding('utf8')
    res.on('data', (chunk: string) => {
      rest += chunk
      for (let i = rest.indexOf('\n'); i >= 0; i = rest.indexOf('\n')) {
        const line = rest.slice(0, i)
        rest = rest.slice(i + 1)
        try {
          sink.event(id, JSON.parse(line))
        } catch (err) {
          log.warn('browser event unreadable', { id: agentId, err: errorMessage(err) })
        }
      }
    })
    res.on('end', () => ended(''))
    res.on('error', err => ended(errorMessage(err)))
  })
  req.on('error', err => {
    log.warn('browser view failed', { id: agentId, err: errorMessage(err) })
    ended(errorMessage(err))
  })
  req.end()
  open.set(id, { socket, req })
  log.debug('browser view opened', { id: agentId })
  return ''
}

function post(id: string, path: string, body: unknown): Promise<string> {
  const at = open.get(id)
  if (!at) return Promise.resolve('the browser view is closed')
  return new Promise(resolve => {
    const req = request({ socketPath: at.socket, path, method: 'POST', headers: { 'content-type': 'application/json' }, timeout: INPUT_MS }, res => {
      let text = ''
      res.setEncoding('utf8')
      res.on('data', (c: string) => (text += c))
      res.on('end', () => resolve(res.statusCode === 204 ? '' : text.slice(0, 200) || `status ${res.statusCode}`))
    })
    req.on('timeout', () => req.destroy(new Error('the browser did not answer')))
    req.on('error', err => {
      log.warn('browser input failed', { path, err: errorMessage(err) })
      resolve(errorMessage(err))
    })
    req.end(JSON.stringify(body))
  })
}

export const input = (id: string, e: unknown): Promise<string> => post(id, '/input', e)
export const pick = (id: string, tab: string | null): Promise<string> => post(id, '/tab', { tab })

export function close(id: string): void {
  asked.delete(id)
  const at = open.get(id)
  if (!at) return
  open.delete(id)
  at.req.destroy()
}

export function closeAll(): void {
  for (const id of [...open.keys()]) close(id)
}

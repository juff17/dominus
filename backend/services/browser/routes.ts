import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { Duplex } from 'node:stream'
import { jobFacts } from '../../agents/roles.ts'
import { BROWSER_PROFILES, BROWSER_SOCKET, CLAUDE_DIR, JOBS_DIR } from '../../core/paths.ts'
import { t } from '../../core/text.ts'
import { type Browsers, Problem as BrowserProblem, browsers } from './hub.ts'
import { BROWSER_API } from './api.ts'
import { type Input, readInput } from './input.ts'
import { accept } from './socket.ts'
import type { Context } from '../../server/context.ts'
import { Problem, type Route, invalid, none, notFound } from '../../server/http.ts'
import { serving } from '../../server/serve.ts'

const serve = serving(BROWSER_API)
const PATH = /^\/cdp\/([0-9a-f]{32})$/
const SAID = { [BrowserProblem.NoChrome]: 'desktop.api.noChrome', [BrowserProblem.Failed]: 'desktop.api.browserFailed', [BrowserProblem.Step]: 'desktop.api.browserStep' } as const

export type SessionBrowsers = { hub: Browsers; routes: Route[]; server: () => Server; start: (listen: (server: Server, path: string) => Promise<void>) => void; close: () => void }

type Options = { hub?: Browsers; idOf?: (jobId: string) => string }

export function sessionBrowsers(ctx: Pick<Context, 'log' | 'agent' | 'hold'>, o: Options = {}): SessionBrowsers {
  const log = ctx.log
  const hub = o.hub ?? browsers({ dir: BROWSER_PROFILES, log })
  const facts = jobFacts(CLAUDE_DIR, JOBS_DIR)
  const idOf = o.idOf ?? (jobId => facts(jobId).browser ?? '')
  const open = new Set<Duplex>()
  let server: Server | null = null

  const need = (agentId: string): string => {
    const a = ctx.agent(agentId)
    if (!a) throw notFound(t('desktop.api.agentGone'))
    const id = a.jobId ? idOf(a.jobId) : ''
    if (!id) throw notFound(t('desktop.api.noBrowser'))
    return id
  }

  async function upgrade(req: IncomingMessage, stream: Duplex, first: Buffer): Promise<void> {
    const id = req.headers.origin === undefined ? PATH.exec(req.url ?? '')?.[1] : undefined
    const refuse = (status: string) => stream.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
    stream.on('error', err => log.debug('browser client failed', { err }))
    if (!id) return void refuse('403 Forbidden')
    const early: string[] = []
    let link: ReturnType<typeof accept> = null
    let isGone = false
    stream.once('close', () => {
      isGone = true
    })
    const attached = await hub.attach(id, {
      send: message => (link ? link.send(message) : void early.push(message)),
      close: () => (link ? link.close() : void stream.destroy()),
    })
    if (!attached) return void refuse('503 Service Unavailable')
    if (isGone) return attached.gone()
    link = accept(req, stream, first, log)
    if (!link) {
      attached.gone()
      return void refuse('400 Bad Request')
    }
    for (const message of early) link.send(message)
    link.listen(attached.say, attached.gone)
  }

  const socketServer = (): Server => {
    const s = createServer((_req, res) => {
      res.writeHead(404)
      res.end()
    })
    s.on('upgrade', (req, stream, first) => {
      open.add(stream)
      stream.once('close', () => open.delete(stream))
      upgrade(req, stream, first).catch((err: unknown) => {
        log.error('browser connection failed', { err })
        stream.destroy()
      })
    })
    return s
  }

  return {
    hub,
    server: socketServer,
    start: listen => {
      const s = socketServer()
      server = s
      listen(s, BROWSER_SOCKET).catch((err: unknown) => log.error('browser socket not opened', { path: BROWSER_SOCKET, err }))
      hub.sweep()
    },
    close: () => {
      hub.close()
      for (const stream of open) stream.destroy()
      server?.close()
    },
    routes: [
      serve('GET /v1/agents/{agentId}/browser/stream', ({ params }) => {
        const id = need(params.agentId)
        return {
          status: 200,
          stream: to => {
            const release = ctx.hold(to)
            const off = hub.watch(id, { state: state => to.send('state', state), frame: frame => to.send('frame', frame) })
            return () => {
              off()
              release()
            }
          },
        }
      }),
      serve('POST /v1/agents/{agentId}/browser/input', async ({ params, body }) => {
        const id = need(params.agentId)
        const inputs = body.events.map(readInput)
        const read = inputs.filter((x): x is Input => x !== null)
        if (read.length !== inputs.length) throw invalid('events', 'events the browser knows')
        const problem = await hub.act(id, read)
        if (problem) throw new Problem(503, 'browser', t(SAID[problem]))
        return none()
      }),
    ],
  }
}

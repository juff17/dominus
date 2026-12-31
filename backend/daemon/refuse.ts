import type { IncomingMessage, ServerResponse } from 'node:http'
import { buildVersion } from '../core/build.ts'
import { Problem, ok, problemReply, send } from '../server/http.ts'

export const refuse =
  (why: string) =>
  (req: IncomingMessage, res: ServerResponse): void => {
    req.resume()
    if (req.url === '/v1/health') return void send(res, ok({ version: '1', build: buildVersion(), pid: process.pid, agentdAt: 0, streams: 0, mcpPort: 0 }))
    send(res, problemReply(new Problem(503, 'data-not-opened', 'Dominus can’t open your data', why)))
  }

import type { IncomingMessage, ServerResponse } from 'node:http'
import { API_NUMBER, buildVersion, codeBuild } from '../core/build.ts'
import { Problem, ok, problemReply, send } from '../server/http.ts'

export const refuse =
  (why: string) =>
  (req: IncomingMessage, res: ServerResponse): void => {
    req.resume()
    if (req.url === '/v1/health') return void send(res, ok({ version: String(API_NUMBER), build: buildVersion(), code: codeBuild(), pid: process.pid, agentdAt: 0, streams: 0, mcpPort: 0 }))
    send(res, problemReply(new Problem(503, 'data-not-opened', 'Dominus can’t open your data', why)))
  }

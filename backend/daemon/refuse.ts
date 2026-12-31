import { type IncomingMessage, type Server, type ServerResponse, createServer } from 'node:http'
import { API_NUMBER, buildVersion, codeBuild } from '../core/build.ts'
import { Problem, ok, problemReply, send } from '../server/http.ts'

const refuse =
  (why: string) =>
  (req: IncomingMessage, res: ServerResponse): void => {
    req.resume()
    if (req.url === '/v1/health') return void send(res, ok({ version: String(API_NUMBER), build: buildVersion(), code: codeBuild(), pid: process.pid, agentdAt: 0, streams: 0, mcpPort: 0, refused: why }))
    send(res, problemReply(new Problem(503, 'data-not-opened', 'Dominus can’t open your data', why)))
  }

export const refusing = (why: string): Server => createServer(refuse(why))

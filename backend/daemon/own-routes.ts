import { API_NUMBER, buildVersion, codeBuild } from '../core/build.ts'
import type { Scope, Tokens } from '../server/auth.ts'
import { Problem, none } from '../server/http.ts'
import type { Part } from '../server/module.ts'
import { serving, servingRaw } from '../server/serve.ts'
import { OWN_API } from './api.ts'
import type { Hub } from './context.ts'
import { type McpAccess, mcpSessionRoutes } from './mcp-sessions.ts'
import { callerSnapshot } from './snapshot.ts'

const VERSION = String(API_NUMBER)
const BUILD = buildVersion()
const CODE = codeBuild()
const serve = serving(OWN_API)

export const forbidden = (scope: string): Problem => new Problem(403, 'forbidden', `This token can’t ${scope}`)

type Own = { tokens: Tokens; mcp: McpAccess; stop: (by: string) => void }

export const ownRoutes = (hub: Hub, { tokens: tok, mcp, stop }: Own): Part => ({
  routes: [
    servingRaw(OWN_API)('POST /v1/tokens', ({ body: { name, scopes }, answer }, req) => {
      const missing = scopes.find((s: Scope) => !req.scopes.has(s))
      if (missing) throw forbidden(missing)
      const token = tok.mint(scopes, name)
      hub.log.info('token minted', { id: name, scopes })
      return answer(201, { token, scopes })
    }),
    serve('GET /v1/tokens', ({ answer }) => answer(200, { tokens: tok.list() })),
    serve('DELETE /v1/tokens/{tokenName}', ({ params: { tokenName } }) => {
      if (!tok.revoke(tokenName)) throw new Problem(404, 'not-found', 'No token has that name')
      hub.log.info('token revoked', { id: tokenName })
      return none()
    }),
    serve('GET /v1/health', ({ answer }) => answer(200, { version: VERSION, build: BUILD, code: CODE, pid: process.pid, agentdAt: hub.state()?.at ?? 0, streams: hub.streams(), mcpPort: mcp.port(), refused: '' })),
    serve('POST /v1/stop', ({ body: { by }, answer }) => {
      stop(by)
      return answer(202, { pid: process.pid })
    }),
    ...mcpSessionRoutes(mcp),
    serve('GET /v1/snapshot', ({ caller, answer }) => {
      const whole = hub.whole()
      return answer(200, caller ? callerSnapshot(whole, caller, hub.agents()) : whole)
    }),
    serve('GET /v1/agents', ({ answer }) => answer(200, { agents: hub.snapshot().agents })),
  ],
})

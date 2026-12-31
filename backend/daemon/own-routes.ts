import { Problem, invalid, none, objectBody, ok, route, str, strings } from '../server/http.ts'
import { MINTABLE, RouteScope, type Scope, type Tokens, isScope } from '../server/auth.ts'
import type { Part } from '../server/module.ts'
import { callerSnapshot } from '../services/snapshot.ts'
import { buildVersion } from '../core/build.ts'
import type { Hub } from './context.ts'
import { type McpAccess, mcpSessionRoutes } from './mcp-sessions.ts'

const VERSION = '1'
const BUILD = buildVersion()

export const forbidden = (scope: string): Problem => new Problem(403, 'forbidden', `This token can’t ${scope}`)

export const ownRoutes = (hub: Hub, tok: Tokens, mcp: McpAccess): Part => ({
  routes: [
    route('POST', '/v1/tokens', RouteScope.Admin, async req => {
      const o = objectBody(await req.body())
      const name = str(o, 'name', { required: true }) ?? ''
      if (name.length > 80) throw invalid('name', 'a name of 80 characters at most')
      const asked = strings(o, 'scopes') ?? []
      if (!asked.length) throw invalid('scopes', 'name at least one scope')
      for (const s of asked) {
        if (!isScope(s) || !MINTABLE.includes(s)) throw invalid('scopes', `a token can’t be given ${s}`)
        if (!req.scopes.has(s)) throw forbidden(s)
      }
      const token = tok.mint(asked as Scope[], name)
      hub.log.info('token minted', { id: name, scopes: asked })
      return ok({ token, scopes: asked }, 201)
    }),
    route('GET', '/v1/tokens', RouteScope.Admin, () => ok({ tokens: tok.list() })),
    route('DELETE', '/v1/tokens/{tokenName}', RouteScope.Admin, req => {
      if (!tok.revoke(req.params.tokenName)) throw new Problem(404, 'not-found', 'No token has that name')
      hub.log.info('token revoked', { id: req.params.tokenName })
      return none()
    }),
    route('GET', '/v1/health', RouteScope.Public, () => ok({ version: VERSION, build: BUILD, pid: process.pid, agentdAt: hub.state()?.at ?? 0, streams: hub.streams(), mcpPort: mcp.port() })),
    ...mcpSessionRoutes(mcp),
    route('GET', '/v1/snapshot', RouteScope.Read, req => ok(req.caller ? callerSnapshot(hub.snapshot(), req.caller, hub.agents()) : hub.snapshot())),
    route('GET', '/v1/agents', RouteScope.Read, () => ok({ agents: hub.snapshot({ revs: false }).agents })),
  ],
})

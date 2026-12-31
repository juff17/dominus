import { t } from '../../core/text.ts'
import type { Context } from '../../server/context.ts'
import { Problem, type Reply, type Request, type Route, conflict, none, notFound } from '../../server/http.ts'
import { servingRaw } from '../../server/serve.ts'
import { OLD_API } from './api.ts'

type Turned = { params?: Record<string, string>; query?: Record<string, string>; body?: unknown }
type Marked = { path?: string; paths?: readonly string[] }

function pathsOf({ path, paths }: Marked): string[] {
  const field = path === undefined ? 'path' : 'paths'
  if ((path === undefined) !== (paths === undefined)) return [...new Set(paths ?? [path ?? ''])]
  throw new Problem(422, 'invalid', path === undefined ? 'path is required' : 'Give path or paths, not both', '', [{ field, message: 'Give path or paths' }])
}
const named = ({ path = '', paths }: Marked, viewed: boolean) => (paths ? { paths: [...new Set(paths)], viewed } : { path, viewed })

export function oldRoutes(hub: Pick<Context, 'agent'>, routes: readonly Route[]): Route[] {
  const serve = servingRaw(OLD_API)
  const ask = async (req: Request, name: string, { params = req.params, query = {}, body }: Turned = {}): Promise<Reply> => {
    const [method, path] = name.split(' ')
    const now = routes.find(r => r.method === method && r.path === path)
    if (!now) throw new Error(`no ${name} for an old address to use`)
    return now.handler({ ...req, params, query: new URLSearchParams(query), body: async () => body ?? {}, isOldAddress: true })
  }
  const act = (req: Request, body: Record<string, unknown>) => ask(req, 'POST /v1/pipelines/{pipelineKey}/actions', { body, query: waits(req) })
  const waits = (req: Request): Record<string, string> => (req.query.get('wait') === 'true' ? { wait: 'true' } : {})
  const json = (reply: Reply): Record<string, unknown> => ('json' in reply ? (reply.json as Record<string, unknown>) : {})

  return [
    serve('POST /v1/sessions', (_, req) => ask(req, 'POST /v1/agents', { body: { isBlank: true }, query: waits(req) })),
    serve('POST /v1/agents/{agentId}/seen', (_, req) => ask(req, 'PUT /v1/agents/{agentId}/marks', { body: { isSeen: true } })),
    serve('GET /v1/agents/{agentId}/shell', (_, req) => ask(req, 'GET /v1/agents/{agentId}/terminal', { query: { kind: 'shell' } })),
    serve('PUT /v1/agents/{agentId}/changes/viewed', async ({ body, answer }, req) => {
      await ask(req, 'PUT /v1/agents/{agentId}/marks', { body: { viewed: { paths: pathsOf(body), isOn: body.viewed, base: body.base } } })
      return answer(200, named(body, body.viewed))
    }),
    serve('PUT /v1/agents/{agentId}/flags/reviewed', async ({ body: { id, reviewed }, answer }, req) => {
      await ask(req, 'PUT /v1/agents/{agentId}/marks', { body: { reviewed: { flagId: id, isOn: reviewed } } })
      return answer(200, { id, reviewed })
    }),
    serve('PUT /v1/proposals/{proposalId}/viewed', async ({ body, answer }, req) => {
      await ask(req, 'PUT /v1/proposals/{proposalId}/marks', { body: { viewed: { paths: pathsOf(body), isOn: body.viewed } } })
      return answer(200, named(body, body.viewed))
    }),
    serve('PUT /v1/proposals/{proposalId}/flags/reviewed', async ({ body: { id, reviewed }, answer }, req) => {
      await ask(req, 'PUT /v1/proposals/{proposalId}/marks', { body: { reviewed: { flagId: id, isOn: reviewed } } })
      return answer(200, { id, reviewed })
    }),
    serve('GET /v1/history/{agentId}/transcript', ({ params: { agentId }, query }, req) => {
      if (hub.agent(agentId)) throw conflict('on-board', t('desktop.history.onBoard'))
      return ask(req, 'GET /v1/agents/{agentId}/transcript', { query: { limit: String(query.limit), ...(query.cursor === undefined ? {} : { cursor: query.cursor }) } })
    }),
    serve('GET /v1/agents/{agentId}/diagrams', async ({ params: { agentId }, answer }, req) => {
      const { sessions = [] } = json(await ask(req, 'GET /v1/diagrams', { query: { agentId } })) as { sessions?: { diagrams: never[] }[] }
      if (!sessions.length && !hub.agent(agentId)) throw notFound(t('desktop.api.agentGone'))
      return answer(200, { diagrams: sessions[0]?.diagrams ?? [] })
    }),
    serve('POST /v1/monitors/pr', async ({ body }, req) => ask(req, 'POST /v1/monitors', { body, query: waits(req) })),
    serve('POST /v1/monitors/pipeline', async ({ body }, req) => ask(req, 'POST /v1/monitors', { body, query: waits(req) })),
    serve('POST /v1/pipelines/{pipelineKey}/jobs/{jobId}/retry', ({ params: { jobId } }, req) => act(req, { action: 'retry', jobId })),
    serve('POST /v1/pipelines/{pipelineKey}/jobs/{jobId}/cancel', ({ params: { jobId } }, req) => act(req, { action: 'cancel', jobId })),
    serve('POST /v1/pipelines/{pipelineKey}/retry', (_, req) => act(req, { action: 'retry' })),
    serve('POST /v1/pipelines/{pipelineKey}/cancel', (_, req) => act(req, { action: 'cancel' })),
    serve('POST /v1/pipelines/{pipelineKey}/gates/{gateKey}/run', ({ params: { gateKey } }, req) => act(req, { action: 'run', gateKey })),
    serve('POST /v1/pipelines/{pipelineKey}/dismiss', (_, req) => ask(req, 'PUT /v1/pipelines/{pipelineKey}/marks', { body: { isDismissed: true } })),
    serve('DELETE /v1/pipelines/{pipelineKey}/dismiss', async (_, req) => {
      await ask(req, 'PUT /v1/pipelines/{pipelineKey}/marks', { body: { isDismissed: false } })
      return none()
    }),
    serve('POST /v1/jira/keyring', async ({ answer }, req) => {
      const { name: _name, ...login } = json(await ask(req, 'PUT /v1/jira', { body: { store: 'keyring' } }))
      return answer(200, login as never)
    }),
    serve('GET /v1/logs/places', async ({ query: { path }, answer }, req) => answer(200, json(await ask(req, 'GET /v1/logs/status', { query: { place: path ?? '', inside: 'true' } })).inside as never)),
    serve('POST /v1/tickets/drafts/{draftId}/seen', (_, req) => ask(req, 'PUT /v1/tickets/drafts/{draftId}/marks', { body: { isSeen: true } })),
    serve('POST /v1/untrusted/{repoId}/dismiss', (_, req) => ask(req, 'DELETE /v1/untrusted/{repoId}')),
  ]
}

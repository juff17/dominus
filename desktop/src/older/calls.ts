export type Asked = { method: string; path: string; body?: unknown }
type Reply = { status: number; body: unknown }
type Body = Record<string, unknown>
type Older = { calls: readonly Asked[]; turn?: (body: Body) => unknown }
type Turn = (id: string, body: Body, query: URLSearchParams) => Older | Asked | null

const post = (path: string, body?: unknown): Asked => ({ method: 'POST', path, ...(body === undefined ? {} : { body }) })
const put = (path: string, body: unknown): Asked => ({ method: 'PUT', path, body })
const get = (path: string): Asked => ({ method: 'GET', path })

type Marks = { isSeen?: true; viewed?: { paths: string[]; isOn?: boolean; base?: string }; reviewed?: { flagId: string; isOn?: boolean } }
function marked(subject: string, viewedAt: string, { viewed, reviewed }: Marks): Asked | null {
  if (viewed) return put(`${subject}/${viewedAt}`, { paths: viewed.paths, viewed: viewed.isOn ?? true, ...(viewed.base ? { base: viewed.base } : {}) })
  return reviewed ? put(`${subject}/flags/reviewed`, { id: reviewed.flagId, reviewed: reviewed.isOn ?? true }) : null
}

function onPipeline(key: string, { action, jobId, gateKey }: Body): Asked {
  const at = `/v1/pipelines/${key}`
  if (action === 'run') return post(`${at}/gates/${encodeURIComponent(String(gateKey))}/run`)
  return post(jobId === undefined ? `${at}/${action}` : `${at}/jobs/${encodeURIComponent(String(jobId))}/${action}`)
}

const TURNS: readonly [string, RegExp, Turn][] = [
  ['POST', /^\/v1\/agents$/, (_, body) => (body.isBlank ? post('/v1/sessions', {}) : null)],
  ['PUT', /^\/v1\/agents\/([^/]+)\/marks$/, (id, body) => ((body as Marks).isSeen ? post(`/v1/agents/${id}/seen`) : marked(`/v1/agents/${id}`, 'changes/viewed', body))],
  ['PUT', /^\/v1\/proposals\/([^/]+)\/marks$/, (id, body) => marked(`/v1/proposals/${id}`, 'viewed', body)],
  ['GET', /^\/v1\/agents\/([^/]+)\/terminal$/, (id, _, query) => (query.get('kind') === 'shell' ? get(`/v1/agents/${id}/shell`) : null)],
  ['GET', /^\/v1\/agents\/([^/]+)\/transcript$/, (id, _, query) => ({ calls: ['agents', 'history'].map(at => get(`/v1/${at}/${id}/transcript?${query}`)) })],
  ['GET', /^\/v1\/diagrams$/, (_, _body, query) => (query.get('agentId') ? { calls: [get(`/v1/agents/${encodeURIComponent(query.get('agentId') ?? '')}/diagrams`)], turn: ({ diagrams }) => ({ sessions: [{ diagrams }] }) } : null)],
  ['POST', /^\/v1\/monitors$/, (_, body) => post(`/v1/monitors/${'target' in body ? 'pipeline' : 'pr'}`, body)],
  ['POST', /^\/v1\/pipelines\/([^/]+)\/actions$/, onPipeline],
  ['PUT', /^\/v1\/pipelines\/([^/]+)\/marks$/, (id, body) => ({ method: body.isDismissed ? 'POST' : 'DELETE', path: `/v1/pipelines/${id}/dismiss` })],
  ['GET', /^\/v1\/logs\/status$/, (_, _body, query) => (query.get('inside') === 'true' ? { calls: [get(`/v1/logs/places${query.get('place') ? `?path=${encodeURIComponent(query.get('place') ?? '')}` : ''}`)], turn: inside => ({ inside, details: null, reach: null }) } : null)],
  ['PUT', /^\/v1\/jira$/, (_, body) => (body.store ? post('/v1/jira/keyring') : null)],
  ['PUT', /^\/v1\/tickets\/drafts\/([^/]+)\/marks$/, id => post(`/v1/tickets/drafts/${id}/seen`)],
  ['DELETE', /^\/v1\/untrusted\/([^/]+)$/, id => post(`/v1/untrusted/${id}/dismiss`, {})],
]

function olderFor({ method, path, body }: Asked): Older | null {
  const [bare, search = ''] = path.split('?')
  const query = new URLSearchParams(search)
  const wait = query.get('wait')
  for (const [m, at, turn] of TURNS) {
    const found = m === method ? at.exec(bare) : null
    const to = found && turn(found[1] ?? '', (body ?? {}) as Body, query)
    if (to) return 'calls' in to ? to : { calls: [{ ...to, path: wait === null ? to.path : `${to.path}?wait=${wait}` }] }
  }
  return null
}

export async function callOlder<R extends Reply>(asked: Asked, call: (a: Asked) => Promise<R>): Promise<R> {
  const older = olderFor(asked)
  if (!older) return call(asked)
  const [first, second] = older.calls
  const tried = await call(first)
  const r = tried.status === 404 && second ? await call(second) : tried
  return r.status === 200 && older.turn ? { ...r, body: older.turn(r.body as Body) } : r
}

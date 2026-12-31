import { parseDocument, visit } from 'yaml'
import { BOUND_ROUTES } from '../../backend/server/auth.ts'
import { type Api, type Endpoint, jsonSchema } from '../../backend/server/endpoint.ts'

type Json = Record<string, unknown>
type Schema = Parameters<typeof jsonSchema>[0]
export type Head = Json & { components: Json & { schemas: Json } }

const FLOW_WIDTH = 140
const JSON_TYPE = 'application/json'
const ref = (part: string, name: string): Json => ({ $ref: `#/components/${part}/${name}` })

function shared(schemas: Json) {
  return (schema: Schema, io: 'input' | 'output'): Json => {
    const { $defs = {}, ...rest } = JSON.parse(JSON.stringify(jsonSchema(schema, io)).replaceAll('#/$defs/', '#/components/schemas/')) as Json
    for (const [name, def] of Object.entries($defs as Json)) if (!Object.hasOwn(schemas, name) || io === 'output') schemas[name] = def
    return rest
  }
}

function parametersOf(name: string, path: string, e: Endpoint, plain: ReturnType<typeof shared>): Json[] {
  const { properties = {}, required = [] } = e.query ? plain(e.query, 'input') : {}
  const query = Object.entries(properties as Record<string, Json>).map(([key, { description, ...schema }]) => ({ in: 'query', name: key, ...((required as string[]).includes(key) ? { required: true } : {}), description, schema }))
  const inPath = [...path.matchAll(/\{(\w+)\}/g)].map(([, key]) => ({ in: 'path', name: key, required: true, description: e.params?.[key], schema: { type: 'string' } }))
  return [...inPath, ...query, ...(e.replies[202]?.ref ? [ref('parameters', 'Wait')] : []), ...(BOUND_ROUTES.has(name) && e.scope !== 'public' ? [ref('parameters', 'Caller')] : [])]
}

function contentOf({ schema, types, events }: Endpoint['replies'][number], plain: ReturnType<typeof shared>): Json {
  if (types) {
    const body = types.includes('text/event-stream') ? { schema: { type: 'string' } } : { schema: { type: 'string', format: 'binary' } }
    const told = events ? { 'x-events': Object.fromEntries(Object.entries(events).map(([event, s]) => [event, plain(s, 'output')])) } : {}
    return { content: Object.fromEntries(types.map(t => [t, body])), ...told }
  }
  return schema ? { content: { [JSON_TYPE]: { schema: plain(schema, 'output') } } } : {}
}

const mayRefuse = (query: NonNullable<Endpoint['query']>): boolean => {
  const any = Object.fromEntries(Object.entries(query.shape).map(([k, s]) => [k, s.safeParse(['?']).success ? ['?'] : '?']))
  return [{}, any].some(given => !query.safeParse(given).success)
}

function operation(name: string, e: Endpoint, plain: ReturnType<typeof shared>): Json {
  const [method, path] = name.split(' ')
  const parameters = parametersOf(name, path, e, plain)
  const refused = Object.fromEntries((e.refuses ?? []).map(s => [s, ref('responses', 'Problem')]))
  const replies = Object.entries(e.replies).map(([status, r]) => [status, r.ref ? ref('responses', r.ref) : { description: r.says, ...(r.location ? { headers: { Location: { description: r.location, schema: { type: 'string' } } } } : {}), ...contentOf(r, plain) }])
  const body = e.takes ? Object.fromEntries(e.takes.map(t => [t, { schema: { type: 'string', format: 'binary' } }])) : e.body && { [JSON_TYPE]: { schema: plain(e.body, 'input') } }
  const mayLeaveOut = !!e.body && e.body.safeParse({}).success
  return {
    operationId: e.id,
    'x-scope': e.scope,
    ...(e.scope === 'public' ? { security: [] } : {}),
    ...(e.useInstead ? { deprecated: true } : {}),
    summary: e.summary,
    ...(e.useInstead ? { description: `Use \`${e.useInstead}\` instead. This address goes in the release after the next.` } : e.description ? { description: e.description } : {}),
    tags: [e.tag],
    ...(e.dependsOn?.length ? { 'x-depends-on': e.dependsOn } : {}),
    ...(parameters.length ? { parameters } : {}),
    ...(body ? { requestBody: { required: !mayLeaveOut, content: body } } : {}),
    responses: {
      ...Object.fromEntries(replies),
      ...(method === 'GET' && !path.includes('{') ? {} : { 400: ref('responses', 'BadRequest') }),
      ...(e.scope === 'public' ? {} : { 401: ref('responses', 'Unauthorized'), 403: ref('responses', 'Forbidden') }),
      ...refused,
      ...(body ? { 413: ref('responses', 'TooLarge') } : {}),
      ...(body || (e.query && mayRefuse(e.query)) || e.replies[202]?.ref ? { 422: ref('responses', 'Invalid') } : {}),
    },
  }
}

export function specOf(head: Head, apis: readonly Api[]): Json {
  const schemas: Json = {}
  const plain = shared(schemas)
  const paths: Record<string, Json> = {}
  for (const [name, e] of apis.flatMap(a => Object.entries(a))) {
    const [method, path] = name.split(' ')
    const key = method.toLowerCase()
    if (paths[path]?.[key]) throw new Error(`Two api.ts files describe ${name}`)
    paths[path] = { ...paths[path], [key]: operation(name, e, plain) }
  }
  const { components, ...info } = head
  return { ...info, paths, components: { ...components, schemas: { ...components.schemas, ...schemas } } }
}

export function yamlOf(spec: Json): string {
  const doc = parseDocument(JSON.stringify(spec))
  visit(doc, {
    Collection: (_, node) => void (node.flow = node !== doc.contents && JSON.stringify(node).length < FLOW_WIDTH),
    Scalar: (_, node) => void (node.type = undefined),
  })
  return `# Made by npm run spec from docs/api/head.yaml and each api.ts. Change those instead.\n${doc.toString({ lineWidth: 0, singleQuote: true })}`
}

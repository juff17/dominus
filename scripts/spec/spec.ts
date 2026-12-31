import { parseDocument, visit } from 'yaml'
import { type Api, type Endpoint, jsonSchema } from '../../backend/services/endpoint.ts'

type Json = Record<string, unknown>
const FLOW_WIDTH = 140
const ref = (part: string, name: string): Json => ({ $ref: `#/components/${part}/${name}` })

function operation(method: string, path: string, e: Endpoint, schemas: Json): Json {
  const plain = (schema: Parameters<typeof jsonSchema>[0], io: 'input' | 'output'): Json => {
    const { $defs = {}, ...rest } = JSON.parse(JSON.stringify(jsonSchema(schema, io)).replaceAll('#/$defs/', '#/components/schemas/'))
    Object.assign(schemas, $defs)
    return rest
  }
  const { properties = {}, required = [] } = e.query ? plain(e.query, 'input') : {}
  const query = Object.entries(properties as Record<string, Json>).map(([name, { description, ...schema }]) => ({ in: 'query', name, ...((required as string[]).includes(name) ? { required: true } : {}), description, schema }))
  const inPath = [...path.matchAll(/\{(\w+)\}/g)].map(([, name]) => ({ in: 'path', name, required: true, description: e.params?.[name], schema: { type: 'string' } }))
  const parameters = [...inPath, ...query, ...(e.replies[202] ? [ref('parameters', 'Wait')] : [])]
  const refused = Object.fromEntries((e.refuses ?? []).map(s => [s, ref('responses', 'Problem')]))
  const replies = Object.entries(e.replies).map(([status, { says, schema, ref: shared }]) => [
    status,
    shared ? ref('responses', shared) : { description: says, ...(schema ? { content: { 'application/json': { schema: plain(schema, 'output') } } } : {}) },
  ])
  return {
    operationId: e.id,
    'x-scope': e.scope,
    summary: e.summary,
    tags: [e.tag],
    ...(parameters.length ? { parameters } : {}),
    ...(e.body ? { requestBody: { required: true, content: { 'application/json': { schema: plain(e.body, 'input') } } } } : {}),
    responses: {
      ...Object.fromEntries(replies),
      ...(method === 'GET' && !inPath.length ? {} : { 400: ref('responses', 'BadRequest') }),
      401: ref('responses', 'Unauthorized'),
      403: ref('responses', 'Forbidden'),
      ...refused,
      ...(e.body ? { 413: ref('responses', 'TooLarge') } : {}),
      ...(e.body || e.query ? { 422: ref('responses', 'Invalid') } : {}),
    },
  }
}

function yamlOf(name: string, value: unknown, indent: number): string {
  const doc = parseDocument(JSON.stringify({ [name]: value }))
  visit(doc, {
    Collection: (_, node) => void (node.flow = node !== doc.contents && JSON.stringify(node).length < FLOW_WIDTH),
    Scalar: (_, node) => void (node.type = undefined),
  })
  return doc.toString({ lineWidth: 0, singleQuote: true }).trimEnd().split('\n').map(l => l && ' '.repeat(indent) + l).join('\n')
}

export function withApis(spec: string, apis: readonly Api[]): string {
  const schemas: Json = {}
  const paths = new Map<string, Json>()
  for (const [name, e] of apis.flatMap(a => Object.entries(a))) {
    const [method, path] = name.split(' ')
    paths.set(path, { ...paths.get(path), [method.toLowerCase()]: operation(method, path, e, schemas) })
  }
  const put = (text: string, section: string, key: string, block: string, pad: number): string => {
    const from = text.search(new RegExp(section, 'm'))
    const old = new RegExp(`^ {${pad}}${key.replace(/[{}/]/g, '\\$&')}:(?: .*)?\\n(?:(?: {${pad + 1},}.*)?\\n)*`, 'm').exec(text.slice(from))
    if (from < 0 || !old) throw new Error(`docs/api/openapi.yaml has no ${key}. Add an empty "${key}:" where it belongs, then run npm run spec`)
    const lost = [...old[0].matchAll(/^ {4}(get|put|post|patch|delete):/gm)].map(m => m[1]).filter(m => pad === 2 && !block.includes(`\n    ${m}:`))
    if (lost.length) throw new Error(`${key} still has ${lost.join(' and ')} written by hand. Move every method of a path to its api.ts together`)
    const at = from + old.index
    return `${text.slice(0, at)}${block}\n\n${text.slice(at + old[0].length)}`
  }
  const withPaths = [...paths].reduce((text, [path, item]) => put(text, '^paths:', path, yamlOf(path, item, 2), 2), spec)
  return Object.entries(schemas).reduce((text, [name, s]) => put(text, '^  schemas:', name, yamlOf(name, s, 4), 4), withPaths)
}

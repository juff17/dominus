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
  const { properties = {} } = e.query ? plain(e.query, 'input') : {}
  const query = Object.entries(properties as Record<string, Json>).map(([name, { description, ...schema }]) => ({ in: 'query', name, description, schema }))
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
    Collection: (_, node) => void (node.flow = JSON.stringify(node).length < FLOW_WIDTH),
    Scalar: (_, node) => void (node.type = undefined),
  })
  return doc.toString({ lineWidth: 0, singleQuote: true }).trimEnd().split('\n').map(l => ' '.repeat(indent) + l).join('\n')
}

export function withApis(spec: string, apis: readonly Api[]): string {
  const schemas: Json = {}
  const paths = new Map<string, Json>()
  for (const [name, e] of apis.flatMap(a => Object.entries(a))) {
    const [method, path] = name.split(' ')
    paths.set(path, { ...paths.get(path), [method.toLowerCase()]: operation(method, path, e, schemas) })
  }
  const blocks = [...[...paths].map(([path, item]) => ({ key: path, text: yamlOf(path, item, 2) })), ...Object.entries(schemas).map(([name, s]) => ({ key: name, text: yamlOf(name, s, 4) }))]
  return blocks.reduce((text, { key, text: block }) => {
    const pad = block.length - block.trimStart().length
    const old = new RegExp(`^ {${pad}}${key.replace(/[{}/]/g, '\\$&')}:(?: .*)?\\n(?:(?: {${pad + 1},}.*)?\\n)*`, 'm')
    if (!old.test(text)) throw new Error(`docs/api/openapi.yaml has no ${key}. Add an empty "${key}:" where it belongs, then run npm run spec`)
    return text.replace(old, () => `${block}\n\n`)
  }, spec)
}

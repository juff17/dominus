#!/usr/bin/env node
// dominus-mcp: the stdio MCP server Claude Code starts for each session from
// the dominus plugin (plugins/dominus/.claude-plugin/plugin.json, through bin/dominus-mcp). It is
// how an agent reaches Dominus: it reads state, proposes actions, writes
// tray notes and manages todos, through the tools in tools.ts and nothing
// else, calling dominusd with mcp.token, which can never approve for the
// user (daemon/auth.ts).
//
// JSON-RPC 2.0, one message per line on stdin and stdout, written by hand so
// ghostty/ keeps no dependencies: initialize, ping, tools/list and
// tools/call. stdout is the protocol, so nothing else is written there; the
// log is mcp.log (docs/logging.md).

import { createInterface } from 'node:readline'
import { errorMessage, logger } from '../core/log.ts'
import { callerPid } from './caller.ts'
import { type Api, Unreachable, mcpApi } from './client.ts'
import { type Args, type Tool, type ToolContext, TOOLS, defaultContext, toolNamed } from './tools.ts'

const log = logger('mcp')

export const SERVER = { name: 'dominus', version: '1.0.0' }
// Newest first: an initialize asking for one of these gets it, any other the
// newest.
export const PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05']

const INSTRUCTIONS =
  "Dominus is the user's agent hub. Through these tools you read its state, propose actions that go out under the user's name (they wait for the user in the Agents tray and the desktop app's Approvals), leave tray notes and manage the user's todos. You see and change only your own proposals and notes. You can approve nothing yourself, except your own proposals of a kind the user set to agent."

type Id = string | number | null
type Message = { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: unknown }
export type Reply = { jsonrpc: '2.0'; id: Id; result?: unknown; error?: { code: number; message: string; data?: unknown } }

export const PARSE_ERROR = -32700
export const INVALID_REQUEST = -32600
export const METHOD_NOT_FOUND = -32601
export const INVALID_PARAMS = -32602

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const fail = (id: Id, code: number, message: string): Reply => ({ jsonrpc: '2.0', id, error: { code, message } })

// What's wrong with a tool's arguments, by its schema's required fields,
// types and enums; the rest dominusd checks.
export function argsProblem(schema: Record<string, unknown>, args: Args): string | null {
  const props = (schema.properties ?? {}) as Record<string, { type?: string; enum?: unknown[] }>
  for (const k of (schema.required ?? []) as string[]) if (args[k] === undefined || args[k] === null) return `${k} is required`
  for (const [k, v] of Object.entries(args)) {
    const p = props[k]
    if (!p) return `${k} is not one of this tool's arguments`
    if (v === undefined || v === null) continue
    const ok =
      p.type === 'string' ? typeof v === 'string' : p.type === 'integer' ? Number.isInteger(v) : p.type === 'boolean' ? typeof v === 'boolean' : p.type === 'array' ? Array.isArray(v) : p.type === 'object' ? isObj(v) : true
    if (!ok) return `${k} must be ${p.type === 'integer' ? 'an integer' : `a${p.type === 'array' || p.type === 'object' ? 'n' : ''} ${p.type}`}`
    if (p.enum && !p.enum.includes(v)) return `${k} must be one of ${p.enum.join(', ')}`
  }
  return null
}

const listed = (t: Tool) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema, annotations: { readOnlyHint: t.isReadOnly } })

async function callTool(params: unknown, cx: ToolContext): Promise<{ result: unknown } | { error: [number, string] }> {
  if (!isObj(params) || typeof params.name !== 'string') return { error: [INVALID_PARAMS, 'tools/call needs a tool name'] }
  const tool = toolNamed(params.name)
  if (!tool) return { error: [INVALID_PARAMS, `No tool is named ${params.name}`] }
  const args = params.arguments === undefined ? {} : params.arguments
  if (!isObj(args)) return { error: [INVALID_PARAMS, 'arguments must be an object'] }
  const content = (text: string, isError = false) => ({ result: { content: [{ type: 'text', text }], isError } })
  const bad = argsProblem(tool.inputSchema, args)
  if (bad) return content(bad, true)
  const started = performance.now()
  log.debug('tool started', { id: tool.name })
  try {
    const r = await tool.run(args, cx)
    log.info('tool ran', { id: tool.name, ok: !r.isError, ms: Math.round(performance.now() - started) })
    return content(r.text, Boolean(r.isError))
  } catch (err) {
    // dominusd down is the agent's to hear, not a crash of the server.
    if (err instanceof Unreachable) {
      log.warn('tool failed', { id: tool.name, err, ms: Math.round(performance.now() - started) })
      return content(err.message, true)
    }
    log.error('tool failed', { id: tool.name, err, ms: Math.round(performance.now() - started) })
    return content(`${tool.name} failed: ${errorMessage(err)}`, true)
  }
}

// One message in, its reply out, or null for a notification (which has no
// id, and is answered with nothing).
export async function handle(line: string, cx: ToolContext): Promise<Reply | null> {
  let m: Message
  try {
    m = JSON.parse(line)
  } catch {
    return fail(null, PARSE_ERROR, 'Not JSON')
  }
  if (!isObj(m)) return fail(null, INVALID_REQUEST, 'A message is one JSON object')
  const id: Id = typeof m.id === 'string' || typeof m.id === 'number' ? m.id : null
  const isNotification = !('id' in m)
  if (m.jsonrpc !== '2.0' || typeof m.method !== 'string') return isNotification ? null : fail(id, INVALID_REQUEST, 'Not a JSON-RPC 2.0 request')
  if (isNotification) return null
  const ok = (result: unknown): Reply => ({ jsonrpc: '2.0', id, result })
  switch (m.method) {
    case 'initialize': {
      const asked = isObj(m.params) ? m.params.protocolVersion : undefined
      const protocolVersion = typeof asked === 'string' && PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0]
      return ok({ protocolVersion, capabilities: { tools: { listChanged: false } }, serverInfo: SERVER, instructions: INSTRUCTIONS })
    }
    case 'ping':
      return ok({})
    case 'tools/list':
      return ok({ tools: TOOLS.map(listed) })
    case 'tools/call': {
      const r = await callTool(m.params, cx)
      return 'result' in r ? ok(r.result) : fail(id, ...r.error)
    }
    default:
      return fail(id, METHOD_NOT_FOUND, `${m.method} is not a method this server has`)
  }
}

// Serves stdin until it ends. Calls run side by side (a wait_for_proposal
// takes minutes), each reply written whole on its own line when it's ready.
export function serve(input: NodeJS.ReadableStream, write: (line: string) => void, cx: ToolContext): Promise<void> {
  const lines = createInterface({ input, crlfDelay: Number.POSITIVE_INFINITY })
  const pending = new Set<Promise<void>>()
  lines.on('line', line => {
    if (!line.trim()) return
    const p = handle(line, cx)
      .then(r => {
        if (r) write(`${JSON.stringify(r)}\n`)
      })
      .catch((err: unknown) => log.error('message failed', { err }))
    pending.add(p)
    void p.finally(() => pending.delete(p))
  })
  return new Promise(resolve => lines.once('close', () => void Promise.all([...pending]).then(() => resolve())))
}

async function main(api: Api = mcpApi(callerPid())): Promise<void> {
  log.info('started', { pid: process.pid, caller: callerPid() })
  await serve(process.stdin, line => process.stdout.write(line), defaultContext(api))
  log.info('stopped', { pid: process.pid })
}

if (import.meta.main) await main()

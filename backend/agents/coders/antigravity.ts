import { isAbsolute, join } from 'node:path'
import { type JsonRecord, isRecord, num, records, str } from '../../core/json.ts'
import { ANTIGRAVITY_DIR } from '../../core/paths.ts'
import { CoderId, type HookedCoder, type HookedSession, SessionStatus, type SharedTool, type ToolEvent, isSessionId } from './coder.ts'

const REQUEST = /^<USER_REQUEST>\n([\s\S]*)\n<\/USER_REQUEST>/
const INTERRUPTED = '[Request interrupted by user]'
const ASK = 'ask_question'

const onPath = (name: string) => (a: JsonRecord): SharedTool => ({ name, input: { file_path: a.Path ?? a.AbsolutePath ?? a.TargetFile } })
const command = (a: JsonRecord): SharedTool => ({ name: 'Bash', input: { command: a.CommandLine } })

const TOOLS: Record<string, (args: JsonRecord) => SharedTool> = {
  run_command: command,
  read_file: onPath('Read'),
  view_file: onPath('Read'),
  write_file: onPath('Write'),
  write_to_file: onPath('Write'),
  edit_file: onPath('Edit'),
  replace_file_content: onPath('Edit'),
  multi_replace_file_content: onPath('Edit'),
  grep_search: a => ({ name: 'Grep', input: { pattern: a.Query, path: a.SearchPath } }),
  manage_task: a => (a.Action === 'send_input' ? { name: 'Bash', input: { command: a.Input } } : { name: 'manage_task', input: a }),
  search_web: a => ({ name: 'WebSearch', input: { query: a.query } }),
  read_url_content: a => ({ name: 'WebFetch', input: { url: a.Url } }),
  invoke_subagent: a => ({ name: 'Agent', input: { description: a.Role ?? a.TypeName, prompt: a.Prompt } }),
  call_mcp_tool: a => ({ name: `mcp__${str(a.ServerName)}__${str(a.ToolName)}`, input: isRecord(a.Arguments) ? a.Arguments : {} }),
  [ASK]: a => ({ name: 'AskUserQuestion', input: a }),
}

function sharedTool(name: string, args: JsonRecord): SharedTool {
  return Object.hasOwn(TOOLS, name) ? TOOLS[name](args) : { name, input: args }
}

const callId = (step: number): string => `step-${step}`

function reply(e: JsonRecord, step: number): JsonRecord {
  const calls = records(e.tool_calls)
  const said = str(e.content)
  return {
    type: 'assistant',
    timestamp: e.created_at,
    message: {
      model: str(e.model),
      usage: { input_tokens: num(e.input_tokens), cache_read_input_tokens: num(e.cache_read_tokens) },
      stop_reason: calls.length ? 'tool_use' : 'end_turn',
      content: [
        ...(said ? [{ type: 'text', text: said }] : []),
        ...calls.map((c, i) => ({ type: 'tool_use', id: callId(step + 1 + i), ...sharedTool(str(c.name), isRecord(c.args) ? c.args : {}) })),
      ],
    },
  }
}

function entriesOf(line: string): JsonRecord[] {
  const e: unknown = JSON.parse(line)
  if (!isRecord(e)) return []
  const step = num(e.step_index)
  const user = (content: unknown): JsonRecord => ({ type: 'user', timestamp: e.created_at, message: { content } })
  if (e.type === 'USER_INPUT') return [user(str(e.content).match(REQUEST)?.[1] ?? str(e.content))]
  if (e.type === 'PLANNER_RESPONSE') return [reply(e, step)]
  if (e.source !== 'MODEL') return []
  const result = user([{ type: 'tool_result', tool_use_id: callId(step), is_error: e.status === 'ERROR' }])
  return e.status === 'CANCELED' ? [result, user(INTERRUPTED)] : [result]
}

function statusOf(event: JsonRecord): SessionStatus {
  const tool = isRecord(event.toolCall) ? event.toolCall.name : ''
  if (event.hookEventName === 'Stop') return SessionStatus.Idle
  if (event.hookEventName === 'SessionStart') return str(event.lastUserInput) ? SessionStatus.Busy : SessionStatus.Idle
  return event.hookEventName === 'PreToolUse' && tool === ASK ? SessionStatus.Waiting : SessionStatus.Busy
}

function sessionOf(event: JsonRecord): HookedSession | null {
  const sessionId = str(event.conversationId)
  const root = str(event.rootConversationId)
  if (!isSessionId(sessionId) || (root && root !== sessionId)) return null
  const folder = Array.isArray(event.workspacePaths) ? str(event.workspacePaths[0]) : ''
  return { sessionId, cwd: folder || str(event.cwd), status: statusOf(event) }
}

const PATHS = ['file_path', 'path']

function toolOf(event: JsonRecord): ToolEvent | null {
  if (!isRecord(event.toolCall)) return null
  const args = isRecord(event.toolCall.args) ? event.toolCall.args : {}
  const cwd = str(args.Cwd) || str(event.cwd)
  const { name, input } = sharedTool(str(event.toolCall.name), args)
  const whole = Object.entries(input).map(([k, v]) => [k, PATHS.includes(k) && typeof v === 'string' && v && !isAbsolute(v) && !v.startsWith('~') ? join(cwd, v) : v])
  const root = str(event.rootConversationId) || str(event.conversationId)
  if (root && !isSessionId(root)) return null
  return { name, input: Object.fromEntries(whole), cwd, sessionId: root }
}

const MODE_MAP: Record<string, string> = {
  acceptEdits: 'accept-edits',
  'accept-edits': 'accept-edits',
  auto: 'auto',
  plan: 'plan',
}

export type AntigravityLaunchSpec = {
  model?: string
  effort?: string
  mode?: string
  resume?: string
  prompt?: string
  sandbox?: boolean
  readOnly?: readonly string[]
}

export function antigravityRefusal(spec: Pick<AntigravityLaunchSpec, 'sandbox' | 'readOnly'>): string | null {
  if (spec.readOnly?.length) return 'Antigravity cannot run read-only until the shared sandbox lands.'
  if (spec.sandbox) return 'Antigravity cannot run sandboxed until the shared sandbox lands.'
  return null
}

const AGY_MODEL_FAMILY: Record<string, { id: string; label: string }> = {
  fable: { id: 'gemini-4-neon', label: 'Gemini Neon (Fable)' },
  opus: { id: 'gemini-4-carbon', label: 'Gemini Carbon (Opus)' },
  sonnet: { id: 'gemini-4-hydrogen', label: 'Gemini Hydrogen (Sonnet)' },
  haiku: { id: 'gemini-helium', label: 'Gemini Helium (Haiku)' },
}

export const AGY_MODEL_LABELS: Record<string, string> = Object.fromEntries(Object.entries(AGY_MODEL_FAMILY).map(([k, v]) => [k, v.label]))

const AGY_EFFORTS = new Set(['low', 'medium', 'high', 'xhigh'])

export function antigravityModel(model: string | undefined, effort: string | undefined): { value: string; hasEffort: boolean } | null {
  if (!model || model === 'default') return null
  const family = AGY_MODEL_FAMILY[model]
  if (!family) return { value: model, hasEffort: false }
  const e = effort && effort !== 'default' ? effort : 'medium'
  const suffix = e === 'max' ? 'xhigh' : AGY_EFFORTS.has(e) ? e : 'medium'
  const capped = family.id === 'gemini-4-carbon' && suffix === 'xhigh' ? 'high' : suffix
  return { value: `${family.id}-${capped}`, hasEffort: true }
}

export function antigravityLaunchArgs(spec: AntigravityLaunchSpec): string[] {
  const args: string[] = []
  const model = antigravityModel(spec.model, spec.effort)
  if (model) args.push('--model', model.value)
  if (!model?.hasEffort && spec.effort && spec.effort !== 'default') args.push('--effort', spec.effort)
  const mode = spec.mode ? MODE_MAP[spec.mode] : undefined
  if (mode) args.push('--mode', mode)
  if (spec.resume) args.push('--conversation', spec.resume)
  if (spec.prompt && !spec.resume) args.push('-i', spec.prompt)
  return args
}

const AGY_PERMISSION = /(?:^|\n)\s*[❯>]\s*(?:1\.\s*)?(?:Allow|Approve)\b/i
const AGY_DENY = /\b(?:Deny|Reject|Decline)\b/i

export function showsAntigravityPermission(screen: string): boolean {
  const tail = screen.split('\n').slice(-18).join('\n')
  return AGY_PERMISSION.test(tail) && AGY_DENY.test(tail)
}

export const antigravity: HookedCoder = {
  id: CoderId.Antigravity,
  program: 'agy',
  isHeadless: argv => argv[1] === 'acp' || argv.some(a => /^--?(p|print|prompt)(=|$)/.test(a)),
  transcriptOf: id => join(ANTIGRAVITY_DIR, 'brain', id, '.system_generated', 'logs', 'transcript_full.jsonl'),
  entriesOf,
  sessionOf,
  toolOf,
  refusal: reason => ({ decision: 'deny', reason }),
}

import { basename } from 'node:path'
import { WORK_SKILL, skillCommand } from '../core/hub-skills.ts'
import { skillLine } from '../core/skills.ts'
import { DRAFT_WRITER, OWN_WORKTREE, READ_ONLY, REVIEW_FLAGS, SANDBOX, SESSION_BROWSER, workSkillLine } from '../core/prompts/shared.ts'
import { ROLE_LINE, ROLE_NAME, TICKET_CORE } from '../core/prompts/ticket.ts'
import { type Image, imageList, imagesLine, withoutImages } from '../core/images.ts'
import { PromptFile, PromptId, instructions, systemPrompt, typedText, withTyped } from '../settings/prompts.ts'
import { fitEffort } from '../settings/models.ts'
import { load as settings } from '../settings/settings.ts'
import { rec } from '../core/json.ts'
import { type Scope, scopeFlag } from '../core/scope.ts'
import { short } from './text.ts'
import { browserEnv, chromePath } from './browser-env.ts'
import { antigravityLaunchArgs, antigravityRefusal } from './coders/antigravity.ts'
import { CoderId } from './coders/coder.ts'
import { sandboxRefusal } from './sandbox.ts'
import { AgentRole, RESUMED_ENV, ROLE_ENV } from './roles.ts'
import { TEST_ENV } from './test-env.ts'
import { LogsRole, agentSettings, logsBuiltIns, logsSettings, monitorSettings, writerSettings } from './shared-settings.ts'
import { LOGS_CHAT, LOGS_WATCHER } from '../core/prompts/logs.ts'

export const SpecKind = { Task: 'task', Monitor: 'monitor', Ticket: 'ticket', Draft: 'draft', Logs: 'logs' } as const
export type SpecKind = (typeof SpecKind)[keyof typeof SpecKind]

type SpecBase = {
  cwd: string
  coder?: CoderId
  model?: string
  mode?: string
  effort?: string
  sandbox?: boolean
  localSockets?: boolean
  readOnly?: string[]
  prompt?: string
  name?: string
  images?: Image[]
}
export type TaskSpec = SpecBase & { kind: typeof SpecKind.Task; worktree?: boolean; skill?: string; agent?: PromptId; hub?: string[]; note?: string; resume?: string; blank?: boolean; role?: Role; key?: string; env?: Record<string, string>; label?: AgentRole | null }
export type MonitorSpec = SpecBase & {
  kind: typeof SpecKind.Monitor
  skill: MonitorId
  target: string
  extra?: string
  lines?: string[]
  typed?: { label: string; text: string }
}
export const Role = { Work: 'work', Review: 'review' } as const
export type Role = (typeof Role)[keyof typeof Role]
export const ROLES: readonly Role[] = Object.values(Role)
const ROLE_SKILL: Record<Role, string> = { work: WORK_SKILL, review: 'check' }
const BEFORE_ROLE_FACT: Record<Role, string> = { work: 'ticket-work', review: 'check' }
const ROLE_PROMPT: Record<Role, PromptId> = { work: PromptId.Ticket, review: PromptId.Review }

export type TicketSpec = SpecBase & { kind: typeof SpecKind.Ticket; key?: string; url: string; lines: string[]; role?: Role; scope?: Scope; skill?: string; fix?: boolean; proof?: boolean; hub?: string[]; env?: Record<string, string> }
export type DraftSpec = SpecBase & { kind: typeof SpecKind.Draft; id: string; lines: string[]; skill?: string; revise?: boolean; resume?: string; sandbox?: never; localSockets?: never; readOnly?: never }
type LogsSpec = Pick<SpecBase, 'cwd' | 'coder' | 'model' | 'effort' | 'prompt'> & { kind: typeof SpecKind.Logs; role: LogsRole; name: string; gate: string; command?: string; hook?: string; resume?: string }
type AgentSpec = TaskSpec | MonitorSpec | TicketSpec | DraftSpec
export type LaunchSpec = AgentSpec | LogsSpec

const DRAFT_SKILL = 'ticket-write'

const ROLE_FACT = new RegExp(`^Role: (${Object.values(ROLE_NAME).join('|')})$`, 'm')
const TICKET_FACT = /^Ticket: (\S+) \([a-z]+\)$/m

export const roleFact = (role: Role): string => `Role: ${ROLE_NAME[role]}`

export type TicketSession = { role: Role; key?: string }

export function ticketSessionOf(said: string): TicketSession | null {
  const fact = said.match(ROLE_FACT)?.[1]
  const role = ROLES.find(r => (fact ? ROLE_NAME[r] === fact : said.trimStart().split(/\s/)[0] === skillCommand(BEFORE_ROLE_FACT[r])))
  if (!role) return null
  const key = said.match(TICKET_FACT)?.[1]
  return key ? { role, key } : { role }
}

export type LaunchPlan = { cwd: string; argv: string[]; name: string; coder?: CoderId; sandboxed?: boolean; localSockets?: boolean; refused?: string; takesEnvironment?: boolean }

export const slug = (s: string): string =>
  String(s)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .split('-')
    .slice(0, 5)
    .join('-')
    .slice(0, 40) || 'agent'

export const MonitorId = { Pr: 'pr', Logs: 'logs' } as const
export type MonitorId = (typeof MonitorId)[keyof typeof MonitorId]
export type MonitorSkill = {
  id: MonitorId
  skill: string
  args: (target: string) => string
  name: (target: string) => string
}

export const MONITORS: MonitorSkill[] = [
  {
    id: MonitorId.Pr,
    skill: 'pr-babysit',
    args: t => t,
    name: t => {
      const num = t.match(/(?:pull|merge_requests)\/(\d+)/)?.[1]
      if (num) return `monitor #${num}`
      if (/\/(?:-\/pipelines|actions\/runs)\/\d|@/.test(t)) return `pipeline ${short(t.replace(/^https?:\/\/[^/]+\//, '').replace(/\/(-\/pipelines|actions\/runs)\//, ' #'), 40)}`
      return `monitor ${basename(t)}`
    },
  },
  {
    id: MonitorId.Logs,
    skill: 'log-watcher',
    args: t => `watch ${t}`,
    name: t => `monitor ${short(t, 30)}`,
  },
]
const monitor = (id: string): MonitorSkill | undefined => MONITORS.find(m => m.id === id)

const socketsOf = (spec: AgentSpec): boolean => spec.localSockets ?? settings()['sandbox.localSockets']

export const APPEND_SYSTEM = '--append-system-prompt'
const SETTINGS = '--settings'

const roleOf = (spec: TaskSpec | TicketSpec): Role | undefined => spec.role ?? (spec.kind === SpecKind.Ticket ? Role.Work : undefined)

const hasBrowser = (spec: AgentSpec): boolean =>
  (spec.kind === SpecKind.Task || spec.kind === SpecKind.Ticket) && (spec.coder ?? settings()['general.coder']) === CoderId.Claude && settings()['general.sessionBrowser'] && chromePath() !== null

const flagRules = (): string[] => (settings()['approvals.flags'] ? [`${REVIEW_FLAGS}\n\n${instructions(PromptFile.Flags)}`] : [])

function standingRules(spec: AgentSpec): (string | false | undefined)[] {
  if (spec.kind === SpecKind.Monitor) return [...flagRules(), instructions(PromptFile.General)]
  if (spec.kind === SpecKind.Draft) return [DRAFT_WRITER, instructions(PromptFile.General)]
  const role = roleOf(spec)
  const own = role ? ROLE_PROMPT[role] : spec.kind === SpecKind.Task && spec.agent ? spec.agent : 'task'
  return [
    spec.kind === SpecKind.Task && !spec.resume && spec.skill && workSkillLine(spec.skill),
    spec.kind === SpecKind.Task && spec.worktree && OWN_WORKTREE,
    spec.readOnly ? READ_ONLY : spec.sandbox && SANDBOX,
    hasBrowser(spec) && SESSION_BROWSER,
    ...(spec.hub ?? []),
    ...(spec.key && role ? [TICKET_CORE, ROLE_LINE[role]] : []),
    ...(spec.readOnly ? [] : flagRules()),
    instructions(PromptFile.General),
    instructions(own),
  ]
}

function chosen(spec: Pick<SpecBase, 'model' | 'mode' | 'effort'>): string[] {
  const flags = [
    ['--model', spec.model],
    ['--permission-mode', spec.mode],
    ['--effort', spec.effort && fitEffort(spec.model ?? 'default', spec.effort)],
  ] as const
  return flags.flatMap(([flag, value]) => (value && value !== 'default' ? [flag, value] : []))
}

function options(spec: AgentSpec): string[] {
  const opts = chosen(spec)
  opts.push(APPEND_SYSTEM, systemPrompt(standingRules(spec)))
  const env = launchEnv(spec)
  const settingsFor = agentRole(spec) === AgentRole.Monitor ? monitorSettings : agentSettings
  opts.push(SETTINGS, spec.kind === SpecKind.Draft ? writerSettings(env) : settingsFor(sandboxed(spec), socketsOf(spec), spec.readOnly, spec.cwd, env))
  return opts
}

export function agentRole(spec: LaunchSpec): AgentRole | null {
  if (spec.kind === SpecKind.Logs) return AgentRole.Logs
  if (spec.kind === SpecKind.Monitor) return AgentRole.Monitor
  if (spec.kind === SpecKind.Draft) return AgentRole.Writer
  const role = roleOf(spec)
  if (role) return ROLE_NAME[role]
  if (spec.kind === SpecKind.Task && spec.label !== undefined) return spec.label
  return spec.kind === SpecKind.Task && spec.agent === PromptId.TodoHandoff ? AgentRole.Todo : AgentRole.New
}

function ticketEnv(spec: AgentSpec): Record<string, string> | undefined {
  if (spec.kind !== SpecKind.Ticket && spec.kind !== SpecKind.Task) return undefined
  const role = roleOf(spec)
  return { ...(role && spec.key ? { DOMINUS_TICKET_ROLE: role, DOMINUS_TICKET: spec.key } : {}), ...spec.env }
}

function launchEnv(spec: AgentSpec): Record<string, string> | undefined {
  const role = agentRole(spec)
  const ticket = ticketEnv(spec)
  const resumed = spec.kind === 'task' && spec.resume ? { [RESUMED_ENV]: spec.resume } : undefined
  const env = { ...(role ? { [ROLE_ENV]: role } : {}), ...ticket, ...resumed, ...(hasBrowser(spec) ? browserEnv() : {}) }
  return Object.keys(env).length ? env : undefined
}

const sandboxed = (spec: AgentSpec): boolean => spec.kind !== SpecKind.Draft && (Boolean(spec.readOnly) || (Boolean(spec.sandbox) && spec.kind !== SpecKind.Monitor))

const takesEnvironment = (spec: AgentSpec): boolean => (spec.kind === SpecKind.Ticket || spec.kind === SpecKind.Task) && !sandboxed(spec) && !spec.env?.[TEST_ENV]

export function withEnv(plan: LaunchPlan, env: Record<string, string>): LaunchPlan {
  const at = plan.argv.indexOf(SETTINGS) + 1
  if (!at) return plan
  const settings = rec(JSON.parse(plan.argv[at]))
  return { ...plan, argv: plan.argv.with(at, JSON.stringify({ ...settings, env: { ...rec(settings.env), ...env } })) }
}

function job(spec: AgentSpec): { prompt: string; name: string } {
  const mon = spec.kind === SpecKind.Monitor ? monitor(spec.skill) : undefined
  if (spec.kind === SpecKind.Monitor && mon) {
    const target = spec.target.trim()
    const extra = spec.extra?.replace(/\s+/g, ' ').trim()
    const first = [`${skillCommand(mon.skill)} ${mon.args(target)}`.trim(), extra].filter(Boolean).join(' ')
    const name = spec.name || mon.name(target)
    const images = imagesLine(imageList(spec.images))
    const head = [first, ...(spec.lines ?? []), images].filter(Boolean).join('\n')
    return { prompt: spec.typed ? withTyped(head, spec.typed.label, spec.typed.text) : head, name }
  }
  if (spec.kind === SpecKind.Ticket) {
    const role = spec.role ?? Role.Work
    const mode = role === Role.Work ? '' : `${spec.scope ? scopeFlag(spec.scope) : ''}${spec.proof ? ' --proof' : ''}${spec.fix ? ' --fix' : ' --feedback'}`
    const prompt = [`${spec.skill ? skillLine(spec.skill) : skillCommand(ROLE_SKILL[role])} ${spec.url.trim()}${mode}`, ...spec.lines].filter(Boolean).join('\n')
    return { prompt, name: spec.name || slug(spec.url) }
  }
  if (spec.kind === SpecKind.Draft) {
    const first = `${spec.skill ? skillLine(spec.skill) : skillCommand(DRAFT_SKILL)} ${spec.revise ? 'revise' : 'write'} draft ${spec.id}`
    const prompt = [first, ...spec.lines, imagesLine(imageList(spec.images))].filter(Boolean).join('\n')
    return { prompt, name: spec.name || `draft ${spec.id}` }
  }
  const typed = spec.prompt ?? ''
  const name = spec.name || slug(withoutImages(typed))
  const images = imagesLine(imageList(spec.images))
  const prompt = [typedText(typed), images, spec.kind === SpecKind.Task && spec.note].filter(Boolean).join('\n\n')
  return { prompt, name }
}

function logsPlan(spec: LogsSpec): LaunchPlan {
  const coder = spec.coder ?? settings()['general.coder']
  const rules = spec.role === LogsRole.Chat ? [LOGS_CHAT, instructions(PromptFile.Logs)] : [LOGS_WATCHER]
  const rulesText = rules.filter(Boolean).join('\n\n')
  const logSettings = logsSettings(spec.role, spec)
  if (coder === CoderId.Antigravity) {
    const args = antigravityLaunchArgs({ model: spec.model, effort: spec.effort, mode: 'plan', resume: spec.resume, prompt: spec.prompt })
    return { cwd: spec.cwd, argv: ['agy', ...args, APPEND_SYSTEM, rulesText, SETTINGS, logSettings], name: spec.name, coder: CoderId.Antigravity }
  }
  const opts = [...chosen({ ...spec, mode: 'dontAsk' }), `--tools=${logsBuiltIns(spec.role)}`, APPEND_SYSTEM, rulesText, '--settings', logSettings]
  return { cwd: spec.cwd, argv: ['claude', '--bg', '--name', spec.name, ...(spec.resume ? ['--resume', spec.resume] : []), ...opts, ...(spec.prompt ? [spec.prompt] : [])], name: spec.name }
}

export function launch(spec: LaunchSpec): LaunchPlan {
  if (spec.kind === SpecKind.Logs) return logsPlan(spec)
  const coder = spec.coder ?? settings()['general.coder']
  if (coder === CoderId.Antigravity) {
    const { prompt: told, name } = job(spec)
    const resume = spec.kind === SpecKind.Task || spec.kind === SpecKind.Draft ? spec.resume : undefined
    const prompt = spec.kind === SpecKind.Task && (spec.blank || spec.resume) ? undefined : told
    const refused = antigravityRefusal(spec)
    const args = antigravityLaunchArgs({ model: spec.model, effort: spec.effort, mode: spec.mode, resume, prompt })
    const rules = systemPrompt(standingRules(spec))
    const env = launchEnv(spec)
    const cfg = spec.kind === SpecKind.Draft ? writerSettings(env) : agentSettings(false, socketsOf(spec), spec.readOnly, spec.cwd, env)
    return {
      cwd: spec.cwd,
      argv: ['agy', ...args, APPEND_SYSTEM, rules, SETTINGS, cfg],
      name,
      coder: CoderId.Antigravity,
      ...(refused ? { refused } : {}),
      ...(takesEnvironment(spec) ? { takesEnvironment: true } : {}),
    }
  }
  const opts = options(spec)
  if (spec.kind === SpecKind.Task && spec.resume) return promptless(spec, ['--resume', spec.resume, ...opts], spec.name || spec.resume)
  if (spec.kind === SpecKind.Task && spec.blank) return promptless(spec, opts, spec.name || 'new-session')
  const { prompt: told, name } = job(spec)
  const prompt = told.startsWith('-') ? ` ${told}` : told
  const sandbox = sandboxed(spec)
  const refused = sandbox ? sandboxRefusal(spec.cwd) : null
  const named = spec.kind === SpecKind.Task ? [] : ['--name', name]
  const resumed = spec.kind === SpecKind.Draft && spec.resume ? ['--resume', spec.resume] : []
  return { cwd: spec.cwd, argv: ['claude', '--bg', ...named, ...resumed, ...opts, prompt], name, sandboxed: sandbox, ...(sandbox ? { localSockets: socketsOf(spec) } : {}), ...(refused ? { refused } : {}), ...(takesEnvironment(spec) ? { takesEnvironment: true } : {}) }
}

function promptless(spec: TaskSpec, args: string[], name: string): LaunchPlan {
  const sandbox = sandboxed(spec)
  const refused = sandbox ? sandboxRefusal(spec.cwd) : null
  return { cwd: spec.cwd, argv: ['claude', '--bg', ...args], name, sandboxed: sandbox, ...(sandbox ? { localSockets: socketsOf(spec) } : {}), ...(refused ? { refused } : {}), ...(takesEnvironment(spec) ? { takesEnvironment: true } : {}) }
}

export function jobIdOf(out: string): string {
  const text = out.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
  return text.match(/\bbackgrounded\b[^\w-]+([\w-]+)/i)?.[1] ?? text.match(/\bclaude attach ([\w-]+)/)?.[1] ?? ''
}

export type BgRun = { exit: number | null; out: string; error?: Error }
type Chunks = { on(event: 'data', listener: (chunk: Buffer | string) => void): unknown } | null
export type BgChild = {
  stdout: Chunks
  stderr: Chunks
  on(event: 'error', listener: (err: Error) => void): unknown
  on(event: 'close', listener: (code: number | null) => void): unknown
  unref(): void
}
export type BgSpawn = (cmd: string, args: string[], opts: { cwd: string; detached: true; stdio: ['ignore', 'pipe', 'pipe'] }) => BgChild

const BG_TIMEOUT_MS = 60_000

export class BgTimeout extends Error {}

export function startBg(spawn: BgSpawn, claude: string, plan: LaunchPlan, cwd = plan.cwd, timeoutMs = BG_TIMEOUT_MS): Promise<BgRun> {
  return new Promise(resolve => {
    let out = ''
    let settled = false
    const done = (r: BgRun) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(r)
    }
    const timer = setTimeout(() => done({ exit: null, out, error: new BgTimeout(`claude --bg gave no answer in ${Math.round(timeoutMs / 1000)}s`) }), timeoutMs)
    timer.unref()
    let child: BgChild
    try {
      child = spawn(claude, plan.argv.slice(1), { cwd, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (err) {
      done({ exit: null, out, error: err instanceof Error ? err : new Error(String(err)) })
      return
    }
    const collect = (b: Buffer | string) => {
      out += b.toString()
    }
    child.stdout?.on('data', collect)
    child.stderr?.on('data', collect)
    child.on('error', error => done({ exit: null, out, error }))
    child.on('close', exit => done({ exit, out }))
    child.unref()
  })
}

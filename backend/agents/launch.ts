import { basename } from 'node:path'
import { skillCommand } from '../core/hub-skills.ts'
import { skillLine } from '../core/skills.ts'
import { DRAFT_WRITER, OWN_WORKTREE, READ_ONLY, SANDBOX } from '../core/prompts/shared.ts'
import { ROLE_LINE, TICKET_CORE } from '../core/prompts/ticket.ts'
import { type Image, imageList, imagesLine, withoutImages } from '../core/images.ts'
import { oneLine } from '../core/plain.ts'
import { HUB, type PromptId, instructions, systemPrompt, typedText, withTyped } from '../settings/prompts.ts'
import { fitEffort } from '../settings/models.ts'
import { load as settings } from '../settings/settings.ts'
import { short } from './text.ts'
import { sandboxRefusal } from './sandbox.ts'
import { agentSettings, writerSettings } from './shared-settings.ts'

type SpecBase = {
  cwd: string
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
export type TaskSpec = SpecBase & { kind: 'task'; worktree?: boolean; agent?: PromptId; hub?: string[]; note?: string; resume?: string; blank?: boolean }
export type MonitorSpec = SpecBase & {
  kind: 'monitor'
  skill: MonitorId
  target: string
  extra?: string
  lines?: string[]
  typed?: { label: string; text: string }
}
export const Role = { Work: 'work', Review: 'review', Test: 'test' } as const
export type Role = (typeof Role)[keyof typeof Role]
export const ROLES: readonly Role[] = Object.values(Role)
export const ROLE_SKILL: Record<Role, string> = { work: 'ticket-work', review: 'review', test: 'test' }
export const ROLE_PROMPT: Record<Role, PromptId> = { work: 'ticket', review: 'review', test: 'test' }

export type TicketSpec = SpecBase & { kind: 'ticket'; key?: string; url: string; lines: string[]; role?: Role; skill?: string; fix?: boolean; hub?: string[] }
export type DraftSpec = SpecBase & { kind: 'draft'; id: string; lines: string[]; skill?: string; revise?: boolean; sandbox?: never; localSockets?: never; readOnly?: never }
export type LaunchSpec = TaskSpec | MonitorSpec | TicketSpec | DraftSpec

const DRAFT_SKILL = 'ticket-write'

export type LaunchPlan = { cwd: string; argv: string[]; name: string; sandboxed?: boolean; localSockets?: boolean; refused?: string }

export const slug = (s: string): string =>
  String(s)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .split('-')
    .slice(0, 5)
    .join('-')
    .slice(0, 40) || 'agent'

export type MonitorId = 'pr' | 'pipe' | 'logs'
export type MonitorSkill = {
  id: MonitorId
  skill: string
  args: (target: string) => string
  name: (target: string) => string
}

export const MONITORS: MonitorSkill[] = [
  {
    id: 'pr',
    skill: 'pr-babysit',
    args: t => t,
    name: t => {
      const num = t.match(/(?:pull|merge_requests)\/(\d+)/)?.[1]
      return num ? `#${num}` : basename(t)
    },
  },
  {
    id: 'pipe',
    skill: 'pipeline-watch',
    args: t => t,
    name: t => `pipeline ${short(t.replace(/^https?:\/\/[^/]+\//, '').replace(/\/(-\/pipelines|actions\/runs)\//, ' #'), 40)}`,
  },
  {
    id: 'logs',
    skill: 'log-watcher',
    args: t => `watch ${t}`,
    name: t => short(t, 30),
  },
]
export const monitor = (id: string): MonitorSkill | undefined => MONITORS.find(m => m.id === id)

const socketsOf = (spec: LaunchSpec): boolean => spec.localSockets ?? settings()['sandbox.localSockets']

export const APPEND_SYSTEM = '--append-system-prompt'

function standingRules(spec: LaunchSpec): (string | false | undefined)[] | null {
  if (spec.kind === 'ticket') return null
  if (spec.kind === 'monitor') return [instructions('general')]
  if (spec.kind === 'draft') return [DRAFT_WRITER, instructions('general')]
  return [spec.worktree && OWN_WORKTREE, spec.sandbox && SANDBOX, ...(spec.hub ?? []), instructions('general'), instructions(spec.agent ?? 'task')]
}

function options(spec: LaunchSpec): string[] {
  const opts: string[] = []
  const flags = [
    ['--model', spec.model],
    ['--permission-mode', spec.mode],
    ['--effort', spec.effort && fitEffort(spec.model ?? 'default', spec.effort)],
  ] as const
  for (const [flag, value] of flags) if (value && value !== 'default') opts.push(flag, value)
  const rules = standingRules(spec)
  if (rules) opts.push(APPEND_SYSTEM, systemPrompt(rules))
  opts.push('--settings', spec.kind === 'draft' ? writerSettings() : agentSettings(sandboxed(spec), socketsOf(spec), spec.readOnly, spec.cwd, ticketEnv(spec)))
  return opts
}

function ticketEnv(spec: LaunchSpec): Record<string, string> | undefined {
  if (spec.kind !== 'ticket' || !spec.key) return undefined
  return { DOMINUS_TICKET_ROLE: spec.role ?? Role.Work, DOMINUS_TICKET: spec.key }
}

const sandboxed = (spec: LaunchSpec): boolean => spec.kind !== 'draft' && (Boolean(spec.readOnly) || (Boolean(spec.sandbox) && spec.kind !== 'monitor'))

function job(spec: LaunchSpec): { prompt: string; name: string } {
  const mon = spec.kind === 'monitor' ? monitor(spec.skill) : undefined
  if (spec.kind === 'monitor' && mon) {
    const target = spec.target.trim()
    const extra = spec.extra?.replace(/\s+/g, ' ').trim()
    const first = [`${skillCommand(mon.skill)} ${mon.args(target)}`.trim(), extra].filter(Boolean).join(' ')
    const name = spec.name || (mon.id === 'pipe' ? mon.name(target) : `monitor ${mon.name(target)}`)
    const images = imagesLine(imageList(spec.images))
    const head = [first, ...(spec.lines ?? []), images].filter(Boolean).join('\n')
    return { prompt: spec.typed ? withTyped(head, spec.typed.label, spec.typed.text) : head, name }
  }
  if (spec.kind === 'ticket') {
    const role = spec.role ?? Role.Work
    const own = [spec.readOnly ? READ_ONLY : spec.sandbox && SANDBOX, ...(spec.hub ?? []), spec.key && TICKET_CORE, spec.key && ROLE_LINE[role], oneLine(instructions('general')).trim(), oneLine(instructions(ROLE_PROMPT[role])).trim()].filter(Boolean).join(' ')
    const mode = role === Role.Work ? '' : spec.fix ? ' --fix' : ' --feedback'
    const prompt = [`${spec.skill ? skillLine(spec.skill) : skillCommand(ROLE_SKILL[role])} ${spec.url.trim()}${mode}`, ...spec.lines, own && `${HUB} ${own}`].filter(Boolean).join('\n')
    return { prompt, name: spec.name || slug(spec.url) }
  }
  if (spec.kind === 'draft') {
    const first = `${spec.skill ? skillLine(spec.skill) : skillCommand(DRAFT_SKILL)} ${spec.revise ? 'revise' : 'write'} draft ${spec.id}`
    const prompt = [first, ...spec.lines, imagesLine(imageList(spec.images))].filter(Boolean).join('\n')
    return { prompt, name: spec.name || `draft ${spec.id}` }
  }
  const typed = spec.prompt ?? ''
  const name = spec.name || slug(withoutImages(typed))
  const images = imagesLine(imageList(spec.images))
  const prompt = [typedText(typed), images, spec.kind === 'task' && spec.note].filter(Boolean).join('\n\n')
  return { prompt, name }
}

export function launch(spec: LaunchSpec): LaunchPlan {
  const opts = options(spec)
  if (spec.kind === 'task' && spec.resume) return promptless(spec, ['--resume', spec.resume, ...opts], spec.name || spec.resume)
  if (spec.kind === 'task' && spec.blank) return promptless(spec, opts, spec.name || 'new-session')
  const { prompt: told, name } = job(spec)
  const prompt = told.startsWith('-') ? ` ${told}` : told
  const sandbox = sandboxed(spec)
  const refused = sandbox ? sandboxRefusal(spec.cwd) : null
  const named = spec.kind === 'task' ? [] : ['--name', name]
  return { cwd: spec.cwd, argv: ['claude', '--bg', ...named, ...opts, prompt], name, sandboxed: sandbox, ...(sandbox ? { localSockets: socketsOf(spec) } : {}), ...(refused ? { refused } : {}) }
}

function promptless(spec: TaskSpec, args: string[], name: string): LaunchPlan {
  const sandbox = sandboxed(spec)
  const refused = sandbox ? sandboxRefusal(spec.cwd) : null
  return { cwd: spec.cwd, argv: ['claude', '--bg', ...args], name, sandboxed: sandbox, ...(sandbox ? { localSockets: socketsOf(spec) } : {}), ...(refused ? { refused } : {}) }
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

export const BG_TIMEOUT_MS = 60_000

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

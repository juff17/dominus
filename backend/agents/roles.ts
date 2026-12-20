import { join } from 'node:path'
import { HUB_PLUGIN } from '../core/hub-skills.ts'
import { isRecord, readJsonFile } from '../core/json.ts'
import { logger, onceLogger } from '../core/log.ts'

const log = logger('watch')

export const AgentRole = { Worker: 'worker', Reviewer: 'reviewer', Tester: 'tester', Writer: 'writer', Todo: 'todo', New: 'new', Monitor: 'monitor', Logs: 'logs' } as const
export type AgentRole = (typeof AgentRole)[keyof typeof AgentRole]
const AGENT_ROLES: readonly AgentRole[] = Object.values(AgentRole)

export const ROLE_ENV = 'DOMINUS_ROLE'
const LOGS_GATE = 'dominus-logs-gate'

export const isHiddenRole = (role: AgentRole | null | undefined): boolean => role === 'logs'

export const isAgentRole = (v: unknown): v is AgentRole => typeof v === 'string' && (AGENT_ROLES as readonly string[]).includes(v)

const ROLE_FACT = /^Role: (worker|reviewer|tester)$/m

const startsWith = (skills: string): RegExp => new RegExp(`^/${HUB_PLUGIN}:(?:${skills})(?=\\s|$)`)

const BY_SKILL: [RegExp, AgentRole][] = [
  [startsWith('ticket-work'), AgentRole.Worker],
  [new RegExp(`${startsWith('check').source}.*\\s--test-only(?=\\s|$)`), AgentRole.Tester],
  [startsWith('review|check'), AgentRole.Reviewer],
  [startsWith('test'), AgentRole.Tester],
  [startsWith('ticket-write'), AgentRole.Writer],
  [startsWith('pr-babysit|pipeline-watch|log-watcher'), AgentRole.Monitor],
]

export function roleOfStart(said: string | undefined): AgentRole | null {
  const text = (said ?? '').trim()
  const fact = text.match(ROLE_FACT)?.[1]
  if (isAgentRole(fact)) return fact
  return BY_SKILL.find(([re]) => re.test(text))?.[1] ?? null
}

export const RESUMED_ENV = 'DOMINUS_RESUMED_FROM'

function settingsOfFlags(flags: unknown): Record<string, unknown> | null {
  if (!Array.isArray(flags)) return null
  const at = flags.indexOf('--settings')
  const raw = at >= 0 ? flags[at + 1] : undefined
  if (typeof raw !== 'string' || !raw.startsWith('{')) return null
  try {
    const s: unknown = JSON.parse(raw)
    return isRecord(s) ? s : null
  } catch {
    return null
  }
}

function envOfFlags(flags: unknown): Record<string, unknown> | null {
  const s = settingsOfFlags(flags)
  return s && isRecord(s.env) ? s.env : null
}

function gatedForLogs(hooks: unknown): boolean {
  const before = isRecord(hooks) && Array.isArray(hooks.PreToolUse) ? hooks.PreToolUse : []
  return before.some(m => isRecord(m) && Array.isArray(m.hooks) && m.hooks.some(h => isRecord(h) && typeof h.command === 'string' && h.command.includes(LOGS_GATE)))
}

export function roleOfFlags(flags: unknown): AgentRole | null {
  const role = envOfFlags(flags)?.[ROLE_ENV]
  if (isAgentRole(role)) return role
  return gatedForLogs(settingsOfFlags(flags)?.hooks) ? 'logs' : null
}

export function resumedOfFlags(flags: unknown): string {
  const from = envOfFlags(flags)?.[RESUMED_ENV]
  return typeof from === 'string' ? from : ''
}

export type JobFacts = { role: AgentRole | null; resumedFrom: string }
const NO_FACTS: JobFacts = { role: null, resumedFrom: '' }

export function jobFacts(claudeDir: string): (jobId: string | null | undefined) => JobFacts {
  const known = new Map<string, JobFacts>()
  return jobId => {
    if (!jobId) return NO_FACTS
    const had = known.get(jobId)
    if (had) return had
    const job = readJsonFile(join(claudeDir, 'jobs', jobId, 'state.json'), onceLogger(log), 'job file unreadable')
    if (!isRecord(job)) return NO_FACTS
    const facts = { role: roleOfFlags(job.respawnFlags), resumedFrom: resumedOfFlags(job.respawnFlags) }
    known.set(jobId, facts)
    return facts
  }
}

export type JobRoles = (jobId: string | null | undefined) => AgentRole | null

export function jobRoles(claudeDir: string): JobRoles {
  const facts = jobFacts(claudeDir)
  return jobId => facts(jobId).role
}

export const roleOf = (recorded: AgentRole | null | undefined, said: string | undefined): AgentRole | null => recorded ?? roleOfStart(said)

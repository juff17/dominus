import { join } from 'node:path'
import { HUB_PLUGIN } from '../core/hub-skills.ts'
import { isRecord, readJsonFile } from '../core/json.ts'
import { logger, onceLogger } from '../core/log.ts'

const log = logger('watch')

export const AGENT_ROLES = ['worker', 'reviewer', 'tester', 'writer', 'todo', 'new', 'monitor'] as const
export type AgentRole = (typeof AGENT_ROLES)[number]

export const ROLE_ENV = 'DOMINUS_ROLE'

export const isAgentRole = (v: unknown): v is AgentRole => typeof v === 'string' && (AGENT_ROLES as readonly string[]).includes(v)

const ROLE_FACT = /^Role: (worker|reviewer|tester)$/m

const startsWith = (skills: string): RegExp => new RegExp(`^/${HUB_PLUGIN}:(?:${skills})(?=\\s|$)`)

const BY_SKILL: [RegExp, AgentRole][] = [
  [startsWith('ticket-work'), 'worker'],
  [startsWith('review'), 'reviewer'],
  [startsWith('test'), 'tester'],
  [startsWith('ticket-write'), 'writer'],
  [startsWith('pr-babysit|pipeline-watch|log-watcher'), 'monitor'],
]

export function roleOfStart(said: string | undefined): AgentRole | null {
  const text = (said ?? '').trim()
  const fact = text.match(ROLE_FACT)?.[1]
  if (isAgentRole(fact)) return fact
  return BY_SKILL.find(([re]) => re.test(text))?.[1] ?? null
}

export function roleOfFlags(flags: unknown): AgentRole | null {
  if (!Array.isArray(flags)) return null
  const at = flags.indexOf('--settings')
  const raw = at >= 0 ? flags[at + 1] : undefined
  if (typeof raw !== 'string' || !raw.startsWith('{')) return null
  try {
    const s: unknown = JSON.parse(raw)
    const role = isRecord(s) && isRecord(s.env) ? s.env[ROLE_ENV] : undefined
    return isAgentRole(role) ? role : null
  } catch {
    return null
  }
}

export type JobRoles = (jobId: string | null | undefined) => AgentRole | null

export function jobRoles(claudeDir: string): JobRoles {
  const known = new Map<string, AgentRole | null>()
  return jobId => {
    if (!jobId) return null
    if (known.has(jobId)) return known.get(jobId) ?? null
    const job = readJsonFile(join(claudeDir, 'jobs', jobId, 'state.json'), onceLogger(log), 'job file unreadable')
    if (!isRecord(job)) return null
    const role = roleOfFlags(job.respawnFlags)
    known.set(jobId, role)
    return role
  }
}

export const roleOf = (recorded: AgentRole | null | undefined, said: string | undefined): AgentRole | null => recorded ?? roleOfStart(said)

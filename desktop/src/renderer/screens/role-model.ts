import type { AgentRole } from '../../../../backend/agents/roles.ts'
import { Tone } from '../states.ts'

export const ROLE_LABEL: Record<AgentRole, string> = { worker: 'Worker', reviewer: 'Reviewer', writer: 'Writer', todo: 'Todo', new: 'General', monitor: 'Monitor', logs: 'Logs' }

export const ROLE_TONE: Partial<Record<AgentRole, Tone>> = { worker: Tone.Info, reviewer: Tone.Watch }

export const TICKET_ROLE = { work: 'worker', review: 'reviewer' } as const

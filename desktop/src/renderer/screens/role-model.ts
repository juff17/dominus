import type { AgentRole } from '../../../../backend/agents/roles.ts'

export const ROLE_LABEL: Record<AgentRole, string> = { worker: 'Worker', reviewer: 'Reviewer', tester: 'Tester', writer: 'Writer', todo: 'Todo', new: 'General', monitor: 'Monitor', logs: 'Logs' }

export const TICKET_ROLE = { work: 'worker', review: 'reviewer', test: 'tester' } as const

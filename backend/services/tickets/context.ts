import type { Agent } from '../../agents/classify.ts'
import { Role } from '../../agents/launch.ts'

export const CONTEXT_MAX = 2000
export const CONTEXT_LABEL = 'Context from the user:'

export type ContextChip = { id: string; label: string; text: string }

export type ChipFacts = {
  agents: readonly { role: Role; agent: Agent }[]
  transcript: (a: Agent) => string | null
}

type Source = { id: string; label: string; roles: readonly Role[]; text: (f: ChipFacts) => string | null }

const workerSession = (path: string): string =>
  `The worker's Claude session transcript is ${path}. Read it to see what the worker did, what it decided and what it left undone.`

const SOURCES: readonly Source[] = [
  {
    id: 'worker-session',
    label: "Worker's session",
    roles: [Role.Review, Role.Test],
    text: f => {
      const worker = f.agents.find(a => a.role === Role.Work)?.agent
      const path = worker ? f.transcript(worker) : null
      return path ? workerSession(path) : null
    },
  },
]

export function contextChips(role: Role, f: ChipFacts): ContextChip[] {
  return SOURCES.filter(s => s.roles.includes(role)).flatMap(s => {
    const text = s.text(f)
    return text ? [{ id: s.id, label: s.label, text }] : []
  })
}

export function contextLine(text: string): string | null {
  const own = text.replace(/\r\n?/g, '\n').trim()
  return own ? `${CONTEXT_LABEL}\n${own}` : null
}

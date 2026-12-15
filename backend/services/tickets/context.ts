import type { Agent } from '../../agents/classify.ts'
import { ROLES, Role } from '../../agents/launch.ts'
import type { Link, Links } from './board.ts'

export const CONTEXT_MAX = 2000
const CONTEXT_LABEL = 'Context from the user:'

export type ContextChip = { id: string; label: string; text: string }
export type SessionAt = Pick<Agent, 'id' | 'cwd'>

type Sessions = {
  links: Links | undefined
  live: (role: Role) => SessionAt | null
  past?: (link: Link) => SessionAt | undefined
  transcript?: (s: SessionAt) => string | null
}

const NAMES: Record<Role, string> = { [Role.Work]: 'worker', [Role.Review]: 'reviewer', [Role.Test]: 'tester' }
const LABELS: Record<Role, string> = { [Role.Work]: "Worker's session", [Role.Review]: "Reviewer's session", [Role.Test]: "Tester's session" }

const sessionText = (from: Role, to: Role, path: string): string =>
  `The ${from === to ? 'previous ' : ''}${NAMES[from]}'s Claude session transcript is ${path}. Read it to see what the ${NAMES[from]} did, what it decided and what it left undone.`

export function contextChips(role: Role, s: Sessions): ContextChip[] {
  return ROLES.flatMap(from => {
    const link = s.links?.[from]
    const session = link && (s.live(from) ?? s.past?.(link))
    const path = session && s.transcript?.(session)
    return path ? [{ id: `${NAMES[from]}-session`, label: LABELS[from], text: sessionText(from, role, path) }] : []
  })
}

export function contextLine(text: string): string | null {
  const own = text.replace(/\r\n?/g, '\n').trim()
  return own ? `${CONTEXT_LABEL}\n${own}` : null
}

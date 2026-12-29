import { type Route, Screen } from './api.ts'

export type Left = Pick<Route, 'agentId' | 'id'>

export function sessionLeft(from: Route, before: Left | undefined): Left | undefined {
  if (from.screen !== Screen.Session) return before
  if (from.id) return { id: from.id }
  return from.agentId ? { agentId: from.agentId } : undefined
}

export const backTo = (to: Route, last: Left | undefined): Route => (to.screen === Screen.Session && !to.agentId && !to.id && last ? { ...to, ...last, isReturn: true } : to)

export const Found = { Yes: 'yes', No: 'no', Loading: 'loading' } as const
export type Found = (typeof Found)[keyof typeof Found]
export function settled(route: Route, found: Found): Partial<Route> | null {
  if (!route.isReturn || found === Found.Loading) return null
  return found === Found.Yes ? { isReturn: undefined } : { isReturn: undefined, agentId: undefined, id: undefined }
}

export const inListOrder = <T extends { state: S; lane: S | null }, S extends string>(agents: readonly T[], groups: readonly S[]): T[] => groups.flatMap(g => agents.filter(a => (a.lane ?? a.state) === g))

export function nextAfter<T extends { id: string }>(before: readonly T[], closed: string, now: readonly T[]): T | undefined {
  const at = before.findIndex(x => x.id === closed)
  const order = at < 0 ? before : [...before.slice(at + 1), ...before.slice(0, at)]
  return order.map(o => now.find(x => x.id === o.id)).find(x => x !== undefined)
}

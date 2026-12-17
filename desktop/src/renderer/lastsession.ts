import type { Route } from './api.ts'

export const sessionLeft = (from: Route, before: string | undefined): string | undefined => (from.screen === 'session' ? from.agentId : before)

export const backTo = (to: Route, last: string | undefined): Route => (to.screen === 'session' && !to.agentId && last ? { ...to, agentId: last, isReturn: true } : to)

export function settled(route: Route, found: 'yes' | 'no' | 'loading'): Partial<Route> | null {
  if (!route.isReturn || found === 'loading') return null
  return found === 'yes' ? { isReturn: undefined } : { isReturn: undefined, agentId: undefined }
}

export const inListOrder = <T extends { state: S; lane: S | null }, S extends string>(agents: readonly T[], groups: readonly S[]): T[] => groups.flatMap(g => agents.filter(a => (a.lane ?? a.state) === g))

export function nextAfter<T extends { id: string }>(before: readonly T[], closed: string, now: readonly T[]): T | undefined {
  const at = before.findIndex(x => x.id === closed)
  const order = at < 0 ? before : [...before.slice(at + 1), ...before.slice(0, at)]
  return order.map(o => now.find(x => x.id === o.id)).find(x => x !== undefined)
}

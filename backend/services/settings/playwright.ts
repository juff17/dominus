import type { Agent } from '../../agents/classify.ts'
import { PLAYWRIGHT, playwrightServers } from '../../agents/playwright.ts'
import { type Proc, processes } from '../../core/procfs.ts'
import { type Clients, type Nudged, type Reached, runCommand, showsText } from '../../agents/nudge.ts'

export function reloadPlaywright(w: Clients, a: Reached & Pick<Agent, 'pid'>, all: () => Proc[] = processes): Promise<Nudged> {
  const before = new Set(playwrightServers(a.pid, all()))
  const isNew = () => playwrightServers(a.pid, all()).some(pid => !before.has(pid))
  return runCommand(w, a, `/mcp reconnect ${PLAYWRIGHT}`, screen => showsText(screen, `Reconnected to ${PLAYWRIGHT}`) && isNew())
}

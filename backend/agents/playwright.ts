import type { Proc } from '../core/procfs.ts'

export const PLAYWRIGHT = 'plugin:playwright:playwright'
const SERVER = /@playwright\/mcp|\bplaywright-mcp\b/
const STARTER = /^(\S*\/)?(npm|npx|node|pnpm|yarn|bunx?|playwright-mcp)\b/

export function playwrightServers(claude: number, all: readonly Proc[]): number[] {
  const under = (pid: number) => all.filter(p => p.ppid === pid && SERVER.test(p.cmdline))
  const innermost = (p: Proc): number[] => {
    const next = under(p.pid)
    return next.length ? next.flatMap(innermost) : [p.pid]
  }
  return under(claude)
    .filter(p => STARTER.test(p.cmdline))
    .flatMap(innermost)
}

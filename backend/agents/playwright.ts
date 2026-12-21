import { setTimeout as sleep } from 'node:timers/promises'

import { errCode } from '../core/log.ts'
import { type Proc, alivePid, processes } from '../core/procfs.ts'

const SERVER = /@playwright\/mcp|\bplaywright-mcp\b/
const STARTER = /^(\S*\/)?(npm|npx|node|pnpm|yarn|bunx?|playwright-mcp)\b/
const GONE_WAIT_MS = 3000
const POLL_MS = 50

type Io = { processes: () => Proc[]; kill: (pid: number, signal: NodeJS.Signals) => void; isAlive: (pid: number) => boolean; sleep: (ms: number) => Promise<unknown> }
const system: Io = { processes, kill: (pid, signal) => void process.kill(pid, signal), isAlive: alivePid, sleep }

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

export async function restartPlaywright(claude: number, io: Io = system): Promise<number> {
  const pids = playwrightServers(claude, io.processes())
  const send = (pid: number, signal: NodeJS.Signals) => {
    try {
      io.kill(pid, signal)
    } catch (err) {
      if (errCode(err) !== 'ESRCH') throw err
    }
  }
  for (const pid of pids) send(pid, 'SIGTERM')
  for (let waited = 0; waited < GONE_WAIT_MS && pids.some(io.isAlive); waited += POLL_MS) await io.sleep(POLL_MS)
  for (const pid of pids) if (io.isAlive(pid)) send(pid, 'SIGKILL')
  return pids.length
}

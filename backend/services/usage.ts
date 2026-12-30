import { appendFileSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import { basename, join } from 'node:path'

import { watches } from '../agents/board.ts'
import { type Agent, AgentState } from '../agents/classify.ts'
import type { Logger } from '../core/log.ts'
import type { Memory } from '../core/proc-usage.ts'
import { TICKS_PER_S, type TimedProc } from '../core/procfs.ts'

export const Group = {
  Daemon: 'daemon',
  App: 'app',
  Terminals: 'terminals',
  Workers: 'workers',
  Idle: 'idle',
  Monitors: 'monitors',
  Helpers: 'helpers',
  Watchers: 'watchers',
  Commands: 'commands',
} as const
type Group = (typeof Group)[keyof typeof Group]

type Followed = Pick<Agent, 'pid' | 'state' | 'stopped' | 'monitors' | 'watcher' | 'draftWriter' | 'prompt' | 'since' | 'role'>
type Use = { processes: number; memoryMB: number; swapMB: number; cpuS: number }
export type UsageRecord = { at: string; seconds: number; agents: Partial<Record<Group, number>>; use: Partial<Record<Group, Use>> }

type Roots = { daemon: number; isApp: (cmdline: string) => boolean; sockets: readonly string[]; agents: readonly Followed[] }

const AGENTS: ReadonlySet<Group> = new Set([Group.Workers, Group.Idle, Group.Monitors])
const HELPER = /\bmcp\b/i
const SHELLS = new Set(['sh', 'bash', 'zsh', 'fish', 'dash'])
const WATCHER = /\/services\/watchers\/(?:watch|logs)\.ts\b/

function agentGroup(a: Followed): Group {
  if (watches(a)) return Group.Monitors
  return a.state === AgentState.Working || a.state === AgentState.Needs ? Group.Workers : Group.Idle
}

const isShell = (cmdline: string): boolean => SHELLS.has(basename(cmdline.split(' ')[0] ?? ''))

function childGroup(parent: Group | null, cmdline: string): Group | null {
  if (!parent || !(AGENTS.has(parent) || parent === Group.Commands)) return parent
  if (WATCHER.test(cmdline) && !isShell(cmdline)) return Group.Watchers
  if (AGENTS.has(parent) && HELPER.test(cmdline) && !isShell(cmdline)) return Group.Helpers
  return Group.Commands
}

export function groupsOf(procs: readonly TimedProc[], roots: Roots): Map<number, Group> {
  const agents = new Map(roots.agents.filter(a => !a.stopped).map(a => [a.pid, agentGroup(a)]))
  const byPid = new Map(procs.map(p => [p.pid, p]))
  const found = new Map<number, Group | null>()
  const rootGroup = (p: TimedProc): Group | null => {
    if (p.pid === roots.daemon) return Group.Daemon
    const agent = agents.get(p.pid)
    if (agent) return agent
    if (roots.isApp(p.cmdline)) return Group.App
    return roots.sockets.some(s => p.cmdline.startsWith(`tmux -L ${s} `)) ? Group.Terminals : null
  }
  const groupOf = (p: TimedProc): Group | null => {
    const had = found.get(p.pid)
    if (had !== undefined) return had
    found.set(p.pid, null)
    const parent = byPid.get(p.ppid)
    const group = rootGroup(p) ?? childGroup(parent ? groupOf(parent) : null, p.cmdline)
    found.set(p.pid, group)
    return group
  }
  return new Map(procs.flatMap(p => {
    const group = groupOf(p)
    return group ? [[p.pid, group] as const] : []
  }))
}

const keyOf = (p: TimedProc): string => `${String(p.pid)}:${String(p.start)}`

type Spent = { own: number; reaped: number }

export function ticksSince(now: readonly TimedProc[], before: readonly TimedProc[]): Map<number, Spent> {
  const was = new Map(before.map(p => [keyOf(p), p]))
  const parents = new Map(before.map(p => [p.pid, p]))
  const spent = new Map(
    now.map(p => {
      const had = was.get(keyOf(p))
      return [keyOf(p), { pid: p.pid, own: p.own - (had?.own ?? 0), reaped: p.reaped - (had?.reaped ?? 0) }]
    }),
  )
  const survivorOf = (p: TimedProc): { reaped: number } | undefined => {
    const seen = new Set<number>()
    for (let up = parents.get(p.ppid); up && !seen.has(up.pid); up = parents.get(up.ppid)) {
      const alive = spent.get(keyOf(up))
      if (alive) return alive
      seen.add(up.pid)
    }
    return undefined
  }
  for (const p of before) {
    if (spent.has(keyOf(p))) continue
    const heir = survivorOf(p)
    if (heir) heir.reaped -= p.own + p.reaped
  }
  return new Map([...spent.values()].map(s => [s.pid, { own: Math.max(0, s.own), reaped: Math.max(0, s.reaped) }]))
}

const reapedGroup = (group: Group): Group => (AGENTS.has(group) ? Group.Commands : group === Group.Terminals ? Group.Workers : group)

const round = (n: number): number => Math.round(n * 10) / 10

const KEEP_DAYS = 30
const DAY_MS = 24 * 3600_000
const FILE = /^(\d{4}-\d{2}-\d{2})\.jsonl$/
const dayOf = (at: number): string => new Date(at).toISOString().slice(0, 10)

type UsageWorld = {
  dir: string
  isOn: () => boolean
  roots: () => Roots
  processes: () => TimedProc[]
  memoryOf: (pid: number) => Promise<Memory | null>
  now: () => number
  awakeMs: () => number
  log: Pick<Logger, 'debug' | 'info'>
}

export function usageRecorder(w: UsageWorld): { record: () => Promise<UsageRecord | null> } {
  let last: { awake: number; procs: TimedProc[] } | null = null
  let recording: Promise<UsageRecord | null> | null = null

  function dropOld(at: number): void {
    const oldest = dayOf(at - KEEP_DAYS * DAY_MS)
    for (const name of readdirSync(w.dir)) {
      const day = FILE.exec(name)?.[1]
      if (!day || day >= oldest) continue
      rmSync(join(w.dir, name), { force: true })
      w.log.info('old usage removed', { path: join(w.dir, name) })
    }
  }

  async function step(): Promise<UsageRecord | null> {
    if (!w.isOn()) {
      last = null
      return null
    }
    const at = w.now()
    const awake = w.awakeMs()
    const procs = w.processes()
    const before = last
    last = { awake, procs }
    if (!before) return null
    const roots = w.roots()
    const ticks = ticksSince(procs, before.procs)
    const use: Partial<Record<Group, Use>> = {}
    const useOf = (group: Group): Use => (use[group] ??= { processes: 0, memoryMB: 0, swapMB: 0, cpuS: 0 })
    for (const [pid, group] of groupsOf(procs, roots)) {
      // ast-grep-ignore: await-in-loop
      const memory = await w.memoryOf(pid)
      const u = useOf(group)
      u.processes++
      u.memoryMB += (memory?.kb ?? 0) / 1024
      u.swapMB += (memory?.swapKb ?? 0) / 1024
      const spent = ticks.get(pid)
      if (!spent) continue
      u.cpuS += spent.own / TICKS_PER_S
      if (spent.reaped) useOf(reapedGroup(group)).cpuS += spent.reaped / TICKS_PER_S
    }
    for (const u of Object.values(use)) Object.assign(u, { memoryMB: round(u.memoryMB), swapMB: round(u.swapMB), cpuS: round(u.cpuS) })
    const agents: Partial<Record<Group, number>> = {}
    for (const a of roots.agents) {
      if (a.stopped) continue
      const group = agentGroup(a)
      agents[group] = (agents[group] ?? 0) + 1
    }
    const record = { at: new Date(at).toISOString(), seconds: Math.round((awake - before.awake) / 1000), agents, use }
    mkdirSync(w.dir, { recursive: true, mode: 0o700 })
    appendFileSync(join(w.dir, `${dayOf(at)}.jsonl`), `${JSON.stringify(record)}\n`, { mode: 0o600 })
    dropOld(at)
    w.log.debug('usage recorded', { ms: Math.round(w.awakeMs() - awake), processes: procs.length })
    return record
  }

  return {
    record: () => {
      recording ??= step().finally(() => {
        recording = null
      })
      return recording
    },
  }
}

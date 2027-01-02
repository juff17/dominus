import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, readlinkSync, rmdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { type Logger, errCode, warnOnce } from '../../core/log.ts'
import type { Runner } from '../../core/proc.ts'
import { argvOf, isGone, ofProcess, parentPid, processes, readStat, statFields } from '../../core/procfs.ts'
import { CPU_SHARE, MEMORY_SHARE } from './balance.ts'

const SLICE = 'dominus.slice'
const MANAGER = ['org.freedesktop.systemd1', '/org/freedesktop/systemd1', 'org.freedesktop.systemd1.Manager']
const COMMAND_MS = 5000
const MOST_THREADS = 1000
const HIGH_SHARE = 0.95
const SLICE_WEIGHT = 20
const OWN = 'agent'
const COMMAND = /^cmd-(\d+)-(\d+)$/
const IN_COMMAND = /\/(dominus-agent-\d+-\d+\.scope\/cmd-\d+-\d+)$/m
const SCOPE = /^dominus-agent-(\d+)-\d+\.scope$/
export const Weight = { Agent: 500, Fresh: 100, Heavy: 10 } as const

export type Group = { path: string; pid: number; startedAt: number }
export type Use = { seconds: number; memory: number; isEmpty: boolean; isPaused: boolean }
type Started = { pid: number; argv: string[]; cwd: string; pids: number[] }
type AgentGroup = { path: string; pid: number }

export type Groups = {
  ready: (isOn: boolean) => Promise<boolean>
  adopt: (pid: number) => Promise<void>
  agents: () => AgentGroup[]
  commands: (agent: string) => Group[]
  started: (agent: AgentGroup) => Started[]
  take: (agent: string, s: Started, now: number) => Group | null
  use: (group: string) => Use | null
  wanting: (group: string) => number
  used: () => number
  setWeight: (group: string, weight: number) => void
  setPaused: (group: string, isPaused: boolean) => void
  remove: (group: string) => void
}

type Options = { run: Runner; log: Logger; cores: number; memory: number; uid?: number; root?: string; proc?: string; now?: () => number }

const gone = (err: unknown): boolean => isGone(err) || errCode(err) === 'ENODEV'
const numberIn = (text: string, name: string): number => Number(new RegExp(`^${name}:?\\s+(\\d+)`, 'm').exec(text)?.[1] ?? 0)
export const freeMemory = (read = () => readFileSync('/proc/meminfo', 'utf8')): number => numberIn(read(), 'MemAvailable') * 1024
const held = (stat: string): number => numberIn(stat, 'anon') + numberIn(stat, 'shmem')

export function cgroups({ run, log, cores, memory, uid = process.getuid?.() ?? 0, root = '/sys/fs/cgroup', proc = '/proc', now = Date.now }: Options): Groups {
  const slice = join(root, 'user.slice', `user-${uid}.slice`, `user@${uid}.service`, SLICE)

  function unlessGone<T>(work: () => T): T | undefined {
    try {
      return work()
    } catch (err) {
      if (gone(err)) return undefined
      throw err
    }
  }
  const text = (path: string): string => readFileSync(path, 'utf8')
  function write(path: string, value: string | number): void {
    const fd = openSync(path, 'w')
    try {
      writeFileSync(fd, String(value))
    } finally {
      closeSync(fd)
    }
  }
  const pidsIn = (group: string): number[] => (unlessGone(() => text(join(group, 'cgroup.procs'))) ?? '').split('\n').filter(Boolean).map(Number)
  const folders = (path: string): string[] => (unlessGone(() => readdirSync(path, { withFileTypes: true })) ?? []).filter(d => d.isDirectory()).map(d => d.name)
  const move = (group: string, pids: readonly number[]): void => {
    for (const p of pids) unlessGone(() => write(join(group, 'cgroup.procs'), p))
  }
  const called = async (args: string[], message: string): Promise<boolean> => {
    const r = await run(args, { timeout: COMMAND_MS })
    if (!r.ok) warnOnce(log, message, new Error(r.err), { cmd: args.slice(0, 3) })
    return r.ok
  }

  async function ready(isOn: boolean): Promise<boolean> {
    const limits = isOn ? [`CPUQuota=${Math.round(cores * CPU_SHARE * 100)}%`, `MemoryMax=${Math.round(memory * MEMORY_SHARE)}`, `MemoryHigh=${Math.round(memory * MEMORY_SHARE * HIGH_SHARE)}`, `CPUWeight=${SLICE_WEIGHT}`] : ['CPUQuota=', 'MemoryMax=infinity', 'MemoryHigh=infinity', 'CPUWeight=']
    if (isOn && !(await called(['systemctl', '--user', 'start', SLICE], 'agents’ group not started'))) return false
    return (await called(['systemctl', '--user', 'set-property', '--runtime', SLICE, ...limits], 'agents’ group not limited')) && existsSync(slice)
  }

  function familyOf(pid: number): number[] {
    const all = processes(proc)
    const family = [pid]
    for (const p of family) family.push(...all.filter(x => x.ppid === p && !family.includes(x.pid)).map(x => x.pid))
    return family
  }

  const groupOf = (pid: number): string => ofProcess(pid, p => text(join(proc, String(p), 'cgroup'))) ?? ''

  async function adopt(pid: number): Promise<void> {
    const at = groupOf(pid)
    if (!at || at.includes(`/${SLICE}/`)) return
    const pids = familyOf(pid)
    const unit = `dominus-agent-${pid}-${now()}.scope`
    const ok = await called(['busctl', '--user', 'call', ...MANAGER, 'StartTransientUnit', 'ssa(sv)a(sa(sv))', unit, 'fail', '4', 'PIDs', 'au', String(pids.length), ...pids.map(String), 'Slice', 's', SLICE, 'Delegate', 'b', 'true', 'CollectMode', 's', 'inactive-or-failed', '0'], 'agent not put in its group')
    if (ok) log.info('agent in its group', { pid, unit, processes: pids.length })
  }

  function tidy(agent: string): void {
    const loose = pidsIn(agent)
    const own = join(agent, OWN)
    unlessGone(() => mkdirSync(own, { recursive: true }))
    move(own, loose)
    if (pidsIn(agent).length || text(join(agent, 'cgroup.subtree_control')).includes('memory')) return
    write(join(agent, 'cgroup.subtree_control'), '+cpu +memory')
    write(join(own, 'cpu.weight'), Weight.Agent)
  }

  function agents(): AgentGroup[] {
    return folders(slice).flatMap(name => {
      const pid = Number(SCOPE.exec(name)?.[1])
      if (!pid) return []
      const path = join(slice, name)
      try {
        unlessGone(() => tidy(path))
      } catch (err) {
        warnOnce(log, 'agent’s group not set up', err, { path })
      }
      return [{ path, pid }]
    })
  }

  const isRunnable = (pid: number, thread: string): boolean => statFields(unlessGone(() => text(join(proc, String(pid), 'task', thread, 'stat'))) ?? ') S')[0] === 'R'

  function wantingIn(group: string): number {
    const threads = pidsIn(group).flatMap(pid => (unlessGone(() => readdirSync(join(proc, String(pid), 'task'))) ?? []).map(thread => ({ pid, thread })))
    return threads.slice(0, MOST_THREADS).filter(x => isRunnable(x.pid, x.thread)).length
  }

  const programOf = (pid: number): string => unlessGone(() => readlinkSync(join(proc, String(pid), 'exe'))) ?? ''

  function started({ path, pid: main }: AgentGroup): Started[] {
    const pids = pidsIn(join(path, OWN))
    const parents = new Map(pids.map(p => [p, ofProcess(p, x => parentPid(readStat(x, proc))) ?? 0]))
    for (const [p, parent] of parents) {
      const left = p === main || parents.has(parent) || parent <= 1 ? undefined : IN_COMMAND.exec(groupOf(parent))?.[1]
      if (left) move(join(slice, left), [p])
    }
    const mine = programOf(main)
    const isAgents = new Map<number, boolean>([[main, true]])
    const rootOf = (pid: number): number | null => {
      if (isAgents.get(pid)) return null
      const parent = parents.get(pid)
      if (!parent || !parents.has(parent)) return null
      const above = rootOf(parent)
      if (above !== null) return above
      if (!isAgents.get(parent)) return null
      if (!isAgents.has(pid)) isAgents.set(pid, programOf(pid) === mine)
      return isAgents.get(pid) ? null : pid
    }
    const found = new Map<number, number[]>()
    for (const p of pids) {
      const r = rootOf(p)
      if (r !== null) found.set(r, [...(found.get(r) ?? []), p])
    }
    return [...found].map(([pid, all]) => ({ pid, pids: all, argv: ofProcess(pid, p => argvOf(p, proc)) ?? [], cwd: unlessGone(() => readlinkSync(join(proc, String(pid), 'cwd'))) ?? '' }))
  }

  return {
    ready,
    adopt,
    agents,
    commands: agent => folders(agent).flatMap(name => {
      const m = COMMAND.exec(name)
      return m ? [{ path: join(agent, name), startedAt: Number(m[1]), pid: Number(m[2]) }] : []
    }),
    started,
    take: (agent, s, at) => {
      const path = join(agent, `cmd-${at}-${s.pid}`)
      return unlessGone(() => {
        mkdirSync(path)
        write(join(path, 'memory.oom.group'), 1)
        move(path, s.pids)
        return { path, pid: s.pid, startedAt: at }
      }) ?? null
    },
    use: group => unlessGone(() => ({
      seconds: numberIn(text(join(group, 'cpu.stat')), 'usage_usec') / 1e6,
      memory: held(text(join(group, 'memory.stat'))),
      isEmpty: numberIn(text(join(group, 'cgroup.events')), 'populated') === 0,
      isPaused: text(join(group, 'cgroup.freeze')).trim() === '1',
    })) ?? null,
    wanting: wantingIn,
    used: () => unlessGone(() => held(text(join(slice, 'memory.stat')))) ?? 0,
    setWeight: (group, weight) => void unlessGone(() => write(join(group, 'cpu.weight'), weight)),
    setPaused: (group, isPaused) => void unlessGone(() => write(join(group, 'cgroup.freeze'), isPaused ? 1 : 0)),
    remove: group => void unlessGone(() => rmdirSync(group)),
  }
}

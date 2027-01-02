import { closeSync, constants, existsSync, mkdirSync, openSync, readFileSync, readdirSync, readlinkSync, rmdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { type Logger, errCode, errorMessage, warnOnce } from '../../core/log.ts'
import type { Runner } from '../../core/proc.ts'
import { argvOf, isGone, ofProcess, parentPid, processes, readStat, statFields } from '../../core/procfs.ts'
import { CPU_SHARE, MEMORY_SHARE } from './balance.ts'

const SLICE = 'dominus.slice'
const MANAGER = ['org.freedesktop.systemd1', '/org/freedesktop/systemd1', 'org.freedesktop.systemd1.Manager']
const COMMAND_MS = 5000
const MOST_THREADS = 1000
const STEP_OUT_MS = 60_000
const HIGH_SHARE = 0.95
const SLICE_WEIGHT = 20
const OWN = 'agent'
const COMMAND = /^cmd-(\d+)-(\d+)$/
const IN_COMMAND = /\/(dominus-agent-\d+-\d+\.scope\/cmd-\d+-\d+)$/m
const SCOPE = /^dominus-agent-(\d+)-\d+\.scope$/
export const Weight = { Agent: 500, Fresh: 100, Heavy: 10 } as const

export type Group = { path: string; pid: number; startedAt: number }
export type Use = { seconds: number; memory: number; killed: number; isEmpty: boolean; isPaused: boolean }
type Started = { pid: number; argv: string[]; cwd: string; pids: number[] }
type AgentGroup = { path: string; pid: number }

export type Groups = {
  ready: (isOn: boolean) => Promise<boolean>
  adopt: (pid: number) => Promise<boolean>
  stepOut: () => Promise<void>
  agents: () => AgentGroup[]
  commands: (agent: string) => Group[]
  started: (agent: AgentGroup) => Started[]
  take: (agent: string, s: Started, now: number) => Group
  use: (group: string) => Use | null
  wanting: (group: string) => number
  used: () => number
  setWeight: (group: string, weight: number) => void
  setPaused: (group: string, isPaused: boolean) => boolean
  remove: (group: string) => void
}

type Options = { run: Runner; log: Logger; cores: number; memory: number; uid?: number; root?: string; proc?: string; self?: number; now?: () => number }

const isClosed = (err: unknown): boolean => errCode(err) === 'EACCES' || errCode(err) === 'EPERM'
const gone = (err: unknown): boolean => isGone(err) || errCode(err) === 'ENODEV'
const numberIn = (text: string, name: string): number => Number(new RegExp(`^${name}:?\\s+(\\d+)`, 'm').exec(text)?.[1] ?? 0)
export const freeMemory = (read = () => readFileSync('/proc/meminfo', 'utf8')): number => numberIn(read(), 'MemAvailable') * 1024
const held = (stat: string): number => numberIn(stat, 'anon') + numberIn(stat, 'shmem')

export function cgroups({ run, log, cores, memory, uid = process.getuid?.() ?? 0, root = '/sys/fs/cgroup', proc = '/proc', self = process.pid, now = Date.now }: Options): Groups {
  const slice = join(root, 'user.slice', `user-${uid}.slice`, `user@${uid}.service`, SLICE)

  let steppedAt = Number.NEGATIVE_INFINITY
  const servers = new Set<number>([self])
  const isSpared = (pids: readonly number[]): boolean => pids.some(p => servers.has(p))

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
    const fd = openSync(path, constants.O_WRONLY | constants.O_TRUNC)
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
  const called = async (args: string[], message: string, id = ''): Promise<boolean> => {
    const r = await run(args, { timeout: COMMAND_MS })
    if (!r.ok) warnOnce(log, message, new Error(r.err), { id, cmd: args.slice(0, 3) })
    return r.ok
  }

  async function ready(isOn: boolean): Promise<boolean> {
    const limits = isOn ? [`CPUQuota=${Math.round(cores * CPU_SHARE * 100)}%`, `MemoryMax=${Math.round(memory * MEMORY_SHARE)}`, `MemoryHigh=${Math.round(memory * MEMORY_SHARE * HIGH_SHARE)}`, `CPUWeight=${SLICE_WEIGHT}`] : ['CPUQuota=', 'MemoryMax=infinity', 'MemoryHigh=infinity', 'CPUWeight=']
    if (isOn && !(await called(['systemctl', '--user', 'start', SLICE], 'agents’ group not started'))) return false
    if (!(await called(['systemctl', '--user', 'set-property', '--runtime', SLICE, ...limits], 'agents’ group not limited'))) return false
    if (!isOn) return true
    const has = existsSync(slice) ? text(join(slice, 'cgroup.controllers')).split(/\s+/) : []
    const missing = ['cpu', 'memory'].filter(c => !has.includes(c))
    if (missing.length) log.warn('agents’ group can’t be limited', { path: slice, missing })
    return !missing.length
  }

  function familyOf(pid: number): number[] {
    const all = processes(proc)
    const family = [pid]
    for (const p of family) family.push(...all.filter(x => x.ppid === p && !family.includes(x.pid)).map(x => x.pid))
    return family
  }

  const parentOf = (pid: number): number => ofProcess(pid, p => parentPid(readStat(p, proc))) ?? 0
  const groupOf = (pid: number): string => ofProcess(pid, p => text(join(proc, String(p), 'cgroup'))) ?? ''

  const moveTo = (unit: string, into: string, pids: readonly number[], message: string): Promise<boolean> =>
    called(['busctl', '--user', 'call', ...MANAGER, 'StartTransientUnit', 'ssa(sv)a(sa(sv))', unit, 'fail', '4', 'PIDs', 'au', String(pids.length), ...pids.map(String), 'Slice', 's', into, 'Delegate', 'b', 'true', 'CollectMode', 's', 'inactive-or-failed', '0'], message, String(pids[0]))

  async function adopt(pid: number): Promise<boolean> {
    const at = groupOf(pid)
    if (!at) return true
    servers.add(parentOf(pid))
    if (at.includes(`/${SLICE}/`)) return true
    const pids = familyOf(pid)
    const unit = `dominus-agent-${pid}-${now()}.scope`
    const isIn = await moveTo(unit, SLICE, pids, 'agent not put in its group')
    if (isIn) log.info('agent in its group', { id: String(pid), unit, processes: pids.length })
    return isIn
  }

  async function stepOut(): Promise<void> {
    if (!groupOf(self).includes(`/${SLICE}/`) || now() - steppedAt < STEP_OUT_MS) return
    steppedAt = now()
    const isOut = await moveTo(`dominusd-${self}-${now()}.scope`, 'app.slice', [self], 'dominusd left in an agent’s group')
    if (isOut) log.info('dominusd out of an agent’s group', { id: String(self) })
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

  function linkOf(pid: number, name: 'exe' | 'cwd'): string {
    try {
      return readlinkSync(join(proc, String(pid), name))
    } catch (err) {
      if (gone(err) || isClosed(err)) return ''
      throw err
    }
  }
  const programOf = (pid: number): string => linkOf(pid, 'exe')

  function started({ path, pid: main }: AgentGroup): Started[] {
    const pids = pidsIn(join(path, OWN))
    const parents = new Map(pids.map(p => [p, parentOf(p)]))
    for (const [p, parent] of parents) {
      const left = p === main || parents.has(parent) || parent <= 1 ? undefined : IN_COMMAND.exec(groupOf(parent))?.[1]
      if (!left || isSpared([p])) continue
      try {
        move(join(slice, left), [p])
      } catch (err) {
        warnOnce(log, 'process not moved to its command', err, { id: String(p) })
      }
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
    return [...found].filter(([, all]) => !isSpared(all)).map(([pid, all]) => ({ pid, pids: all, argv: ofProcess(pid, p => argvOf(p, proc)) ?? [], cwd: linkOf(pid, 'cwd') }))
  }

  return {
    ready,
    adopt,
    stepOut,
    agents,
    commands: agent => folders(agent).flatMap(name => {
      const m = COMMAND.exec(name)
      return m ? [{ path: join(agent, name), startedAt: Number(m[1]), pid: Number(m[2]) }] : []
    }),
    started,
    take: (agent, s, at) => {
      const path = join(agent, `cmd-${at}-${s.pid}`)
      mkdirSync(path)
      try {
        write(join(path, 'memory.oom.group'), 1)
        move(path, s.pids)
        return { path, pid: s.pid, startedAt: at }
      } catch (err) {
        unlessGone(() => rmdirSync(path))
        throw new Error(`a command’s group was not set up: ${errCode(err) ?? errorMessage(err)}`, { cause: err })
      }
    },
    use: group => unlessGone(() => ({
      seconds: numberIn(text(join(group, 'cpu.stat')), 'usage_usec') / 1e6,
      memory: held(text(join(group, 'memory.stat'))),
      killed: numberIn(text(join(group, 'memory.events')), 'oom_kill'),
      isEmpty: numberIn(text(join(group, 'cgroup.events')), 'populated') === 0,
      isPaused: text(join(group, 'cgroup.freeze')).trim() === '1',
    })) ?? null,
    wanting: wantingIn,
    used: () => unlessGone(() => held(text(join(slice, 'memory.stat')))) ?? 0,
    setWeight: (group, weight) => void unlessGone(() => write(join(group, 'cpu.weight'), weight)),
    setPaused: (group, isPaused) => {
      if (isPaused && isSpared(pidsIn(group))) return false
      unlessGone(() => write(join(group, 'cgroup.freeze'), isPaused ? 1 : 0))
      return true
    },
    remove: group => void unlessGone(() => rmdirSync(group)),
  }
}

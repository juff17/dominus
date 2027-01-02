import type { Cost } from './cost.ts'

export type Budget = Cost
export type Running = {
  id: string
  startedAt: number
  cores: number
  memory: number
  recent: number
  seconds: number
  isHeavy: boolean
  expected: Cost | null
  pausedAt: number | null
  pausedMs: number
}
export type Memory = { agents: number; free: number; total: number }

export const CPU_SHARE = 0.85
export const MEMORY_SHARE = 0.8
const CROWDED = 1.75
const MEMORY_ROOM = 0.875
const SPARE = 1.1
const KEPT_FREE = 0.1
const HEAVY_CORES = 1.5
const HEAVY_CORE_SHARE = 0.1
const HEAVY_SECONDS = 3
const HEAVY_MEMORY = 1024 ** 3
const HEAVY_MEMORY_SHARE = 0.05
const TIGHT = 0.85
const EASY = 0.7
const TIGHT_FREE = 0.06
const EASY_FREE = 0.12
const LONGEST_PAUSE_MS = 60_000
const STARTING_MS = 30_000

export const budgetOf = (cores: number, memory: number): Budget => ({ cores: cores * CPU_SHARE, memory: memory * MEMORY_SHARE })

const isLarge = (memory: number, b: Budget): boolean => memory >= Math.max(HEAVY_MEMORY, b.memory * HEAVY_MEMORY_SHARE)
const isManyCores = (cores: number, b: Budget): boolean => cores >= Math.max(HEAVY_CORES, b.cores * HEAVY_CORE_SHARE)
export const isHeavy = (r: Pick<Running, 'cores' | 'memory' | 'seconds'>, b: Budget): boolean => (r.seconds >= HEAVY_SECONDS && isManyCores(r.cores, b)) || isLarge(r.memory, b)

const expectedOf = (r: Running, now: number): Cost | null => (now - r.startedAt < STARTING_MS ? r.expected : null)
export const isWorking = (r: Running, b: Budget, now: number): boolean => expectedOf(r, now) !== null || (r.isHeavy && (isManyCores(r.recent, b) || isLarge(r.memory, b)))

const costNow = (r: Running, now: number): Cost => {
  const expected = expectedOf(r, now)
  return { cores: Math.max(r.recent, expected?.cores ?? 0), memory: Math.max(r.memory, expected?.memory ?? 0) }
}

export function fits(cost: Cost, running: readonly Running[], budget: Budget, memory: Memory, now: number): boolean {
  const heavy = running.filter(r => isWorking(r, budget, now)).map(r => costNow(r, now))
  if (!heavy.length) return true
  const sum = (of: keyof Cost): number => heavy.reduce((n, c) => n + c[of], 0)
  const wanted = cost.memory * SPARE
  return sum('cores') + cost.cores <= budget.cores * CROWDED && sum('memory') + wanted <= budget.memory * MEMORY_ROOM && wanted <= memory.free - memory.total * KEPT_FREE
}

type Step = { pause?: string; resume?: string }

const oldest = (a: Running, b: Running): number => a.startedAt - b.startedAt

export function nextStep(running: readonly Running[], budget: Budget, memory: Memory, now: number): Step {
  const paused = running.filter(r => r.pausedAt !== null).sort(oldest)
  const overdue = paused.find(r => r.pausedMs + now - (r.pausedAt ?? now) >= LONGEST_PAUSE_MS)
  if (overdue) return { resume: overdue.id }
  const active = running.filter(r => r.isHeavy && r.pausedAt === null).sort(oldest)
  const isTight = memory.agents > budget.memory * TIGHT || memory.free < memory.total * TIGHT_FREE
  const newest = active.slice(1).findLast(r => r.pausedMs < LONGEST_PAUSE_MS)
  if (isTight && newest) return { pause: newest.id }
  const isEasy = memory.agents < budget.memory * EASY && memory.free > memory.total * EASY_FREE
  return paused.length && (isEasy || !active.length) ? { resume: paused[0].id } : {}
}

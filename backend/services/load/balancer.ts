import { type Logger, warnOnce } from '../../core/log.ts'
import { type Budget, type Memory, type Running, budgetOf, fits, isHeavy, isWorking, nextStep } from './balance.ts'
import { type Cost, type CostBook, costBook } from './cost.ts'
import { type Group, type Groups, Weight } from './groups.ts'

const STALE_MS = 5000
const MOST_FAILED = 3
const MOST_SCRIPT = 8000
const RETRY_MS = 60_000
const SAVE_MS = 60_000
const TURN_LEFT_MS = 3000
const RESERVED_MS = 3000
const LONGEST_WAIT_MS = 5 * 60_000
const SMOOTH = 0.5
const RECENT_MS = 10_000
const IDLE_CORES = 0.05

type Command = Running & { group: Group; text: string; cwd: string; seenAt: number; wanted: number; looks: number; mostMemory: number; isLow: boolean; mayPause: boolean }
type Turn = { id: string; cost: Cost; since: number; askedAt: number }
type Reserved = { text: string; cost: Cost; at: number }

type BalancerWorld = {
  groups: Groups
  cores: number
  memory: number
  freeMemory: () => number
  isOn: () => boolean
  agentPids: () => Promise<number[]>
  kept: () => unknown
  keep: (book: unknown) => void
  markBusy: (isBusy: boolean) => void
  isLeftOn: () => boolean
  markOn: (isOn: boolean) => void
  tell: (problem: Problem | null) => void
  log: Logger
  now: () => number
}

type Balancer = {
  tick: () => Promise<void>
  adopt: () => Promise<void>
  turn: (asked: { id: string; command: string; cwd: string }) => boolean
  close: () => void
}

const SHELL = /(?:^|\/)(?:ba|z|da|k|fi)?sh$/
const EVAL = "eval '"
const QUOTED = /^(?:[^']|'"'"'|'\\'')*/

function commandIn(argv: readonly string[]): string {
  const shell = argv.findIndex(a => SHELL.test(a))
  const flag = shell < 0 ? -1 : argv.findIndex((a, i) => i > shell && /^-\w*c$/.test(a))
  const script = flag < 0 ? undefined : argv.slice(flag + 1).find(a => !a.startsWith('-'))
  if (!script) return argv.join(' ').trim()
  const at = script.indexOf(EVAL)
  if (at < 0) return script.slice(0, MOST_SCRIPT).trim()
  const quoted = script.slice(at + EVAL.length, at + EVAL.length + MOST_SCRIPT)
  return (QUOTED.exec(quoted)?.[0] ?? '').replace(/'"'"'|'\\''/g, "'").trim()
}

export const Problem = { NotLimited: 'notLimited', NotFreed: 'notFreed' } as const
export type Problem = (typeof Problem)[keyof typeof Problem]

export function createBalancer(w: BalancerWorld): Balancer {
  const budget: Budget = budgetOf(w.cores, w.memory)
  const commands = new Map<string, Command>()
  const turns = new Map<string, Turn>()
  let reserved: Reserved[] = []
  let book: CostBook | null = null
  let isReady = false
  let isMarked: boolean | null = null
  let isThawed = false
  let isTold = false
  let failed = 0
  let tickedAt = Number.NEGATIVE_INFINITY
  let freedAt = Number.NEGATIVE_INFINITY
  let isClosed = false
  let isBusy: boolean | null = null
  let isChanged = false
  let triedAt = Number.NEGATIVE_INFINITY
  let savedAt = w.now()

  const costs = (): CostBook => {
    book ??= costBook(w.kept())
    return book
  }
  const memoryNow = (): Memory => ({ agents: w.groups.used(), free: w.freeMemory(), total: w.memory })

  function each<T>(all: readonly T[], idOf: (x: T) => string, work: (x: T) => void): void {
    for (const x of all) {
      try {
        work(x)
      } catch (err) {
        warnOnce(w.log, 'command not balanced', err, { id: idOf(x) })
      }
    }
  }

  function setBusy(busy: boolean): void {
    if (busy === isBusy) return
    w.markBusy(busy)
    isBusy = busy
  }

  function save(): void {
    savedAt = w.now()
    if (!book || !isChanged) return
    try {
      w.keep(book.saved())
      isChanged = false
    } catch (err) {
      warnOnce(w.log, 'learned costs not saved', err)
    }
  }

  function pausedBy(c: Command, now: number): number {
    return c.pausedMs + (c.pausedAt === null ? 0 : now - c.pausedAt)
  }

  function setPaused(c: Command, isPaused: boolean, now: number): void {
    if (!w.groups.setPaused(c.group.path, isPaused)) {
      c.mayPause = false
      return
    }
    c.pausedMs = pausedBy(c, now)
    c.pausedAt = isPaused ? now : null
    w.log.info(isPaused ? 'command paused' : 'command resumed', { id: c.id, memory: c.memory, ms: c.pausedMs })
  }

  function learn(c: Command, now: number): void {
    if (!c.text) return
    const cores = Math.min(budget.cores, c.wanted / Math.max(1, c.looks))
    costs().learn(c.text, c.cwd, c.isHeavy, { cores, memory: c.mostMemory })
    isChanged = true
    if (c.isHeavy) w.log.debug('heavy command ended', { id: c.id, cores, memory: c.mostMemory, ms: now - c.startedAt })
  }

  function look(c: Command, now: number): void {
    const use = w.groups.use(c.group.path)
    if (!use || use.isEmpty) {
      commands.delete(c.id)
      if (use?.killed) {
        c.isHeavy = true
        w.log.warn('command ran out of memory', { id: c.id, memory: c.mostMemory, limit: budget.memory })
      }
      if (use) learn(c, now)
      w.groups.remove(c.group.path)
      return
    }
    if (use.isPaused !== (c.pausedAt !== null)) {
      c.pausedMs = pausedBy(c, now)
      c.pausedAt = use.isPaused ? now : null
    }
    const passed = (now - c.seenAt) / 1000
    if (passed > 0 && c.pausedAt === null) {
      const used = (use.seconds - c.seconds) / passed
      const wants = used < IDLE_CORES ? used : Math.min(w.cores, Math.max(used, w.groups.wanting(c.group.path)))
      const part = Math.min(1, (passed * 1000) / RECENT_MS)
      c.cores = c.cores * SMOOTH + wants * (1 - SMOOTH)
      c.recent = c.recent * (1 - part) + wants * part
      c.wanted += wants
      c.looks++
    }
    c.seconds = use.seconds
    c.seenAt = now
    c.memory = use.memory
    c.mostMemory = Math.max(c.mostMemory, use.memory)
    c.isHeavy ||= isHeavy(c, budget)
    if (!c.isHeavy || c.isLow) return
    w.groups.setWeight(c.group.path, Weight.Heavy)
    c.isLow = true
  }

  function add(group: Group, text: string, cwd: string, now: number): void {
    const guess = text ? costs().guess(text, cwd) : null
    const use = w.groups.use(group.path)
    commands.set(group.path, {
      id: group.path, group, text, cwd, startedAt: group.startedAt, seenAt: now,
      cores: 0, recent: 0, wanted: 0, looks: 0, memory: use?.memory ?? 0, mostMemory: use?.memory ?? 0, seconds: use?.seconds ?? 0,
      isHeavy: false, expected: guess?.isHeavy ? guess.cost : null, pausedAt: use?.isPaused ? now : null, pausedMs: 0, isLow: false, mayPause: true,
    })
    const at = reserved.findIndex(r => r.text === text)
    if (at >= 0) reserved.splice(at, 1)
  }

  function find(now: number): void {
    each(w.groups.agents(), a => a.path, agent => {
      for (const g of w.groups.commands(agent.path)) if (!commands.has(g.path)) add(g, '', '', now)
      each(w.groups.started(agent), s => String(s.pid), s => {
        add(w.groups.take(agent.path, s, now), commandIn(s.argv), s.cwd, now)
      })
    })
  }

  function tell(problem: Problem | null): void {
    if (problem ? isTold : !isTold) return
    w.tell(problem)
    isTold = problem !== null
  }

  function mark(isOn: boolean): void {
    if (isMarked === isOn) return
    w.markOn(isOn)
    isMarked = isOn
  }

  function freeLeftOver(): void {
    if (isThawed) return
    isMarked = w.isLeftOn()
    if (isMarked) each(w.groups.agents().flatMap(a => w.groups.commands(a.path)), g => g.path, g => w.groups.setPaused(g.path, false))
    isThawed = true
  }

  async function adopt(): Promise<void> {
    if (isClosed || !isReady || !w.isOn()) return
    const pids = await w.agentPids()
    let isAllIn = true
    for (const pid of pids) {
      if (isClosed) return
      try {
        isAllIn = (await w.groups.adopt(pid)) && isAllIn
      } catch (err) {
        isAllIn = false
        warnOnce(w.log, 'agent not put in its group', err, { id: String(pid) })
      }
    }
    failed = isAllIn ? 0 : failed + 1
    if (failed >= MOST_FAILED) tell(Problem.NotLimited)
    else if (isAllIn && pids.length) tell(null)
  }

  async function start(now: number): Promise<boolean> {
    if (isReady) return true
    if (now - triedAt < RETRY_MS) return false
    triedAt = now
    freedAt = Number.NEGATIVE_INFINITY
    mark(true)
    isReady = await w.groups.ready(true)
    if (isReady) w.log.info('agents’ load limited', { ...budget })
    tell(isReady ? null : Problem.NotLimited)
    return isReady
  }

  function letAllRun(): void {
    const now = w.now()
    each([...commands.values()].filter(c => c.pausedAt !== null), c => c.id, c => setPaused(c, false, now))
    setBusy(false)
  }

  const isStillPaused = (): boolean => [...commands.keys()].some(path => w.groups.use(path)?.isPaused)

  async function end(now: number): Promise<void> {
    if (!isMarked || now - freedAt < RETRY_MS) return
    freedAt = now
    triedAt = Number.NEGATIVE_INFINITY
    isReady = false
    find(now)
    letAllRun()
    each([...commands.values()], c => c.id, c => w.groups.setWeight(c.group.path, Weight.Fresh))
    save()
    const isFree = !isStillPaused() && (await w.groups.ready(false))
    tell(isFree ? null : Problem.NotFreed)
    if (!isFree) return
    commands.clear()
    turns.clear()
    reserved = []
    mark(false)
    w.log.info('agents’ load no longer limited', {})
  }

  const waiting = (now: number): Turn[] => {
    for (const [id, t] of turns) if (now - t.askedAt > TURN_LEFT_MS) turns.delete(id)
    return [...turns.values()]
  }
  const asRunning = (r: Reserved): Running => ({ id: r.text, startedAt: r.at, cores: 0, recent: 0, memory: 0, seconds: 0, isHeavy: false, expected: r.cost, pausedAt: null, pausedMs: 0 })

  function step(now: number): void {
    const next = nextStep([...commands.values()].filter(c => c.mayPause || c.pausedAt !== null), budget, memoryNow(), now)
    const c = commands.get(next.pause ?? next.resume ?? '')
    if (c) setPaused(c, next.pause !== undefined, now)
    reserved = reserved.filter(r => now - r.at < RESERVED_MS)
    setBusy(reserved.length > 0 || [...commands.values()].some(x => isWorking(x, budget, now)))
    if (now - savedAt >= SAVE_MS) save()
  }

  return {
    adopt,
    tick: async () => {
      if (isClosed) return
      freeLeftOver()
      if (!w.isOn()) return end(w.now())
      await w.groups.stepOut()
      if (isClosed || !(await start(w.now())) || isClosed) return
      const at = w.now()
      each([...commands.values()], c => c.id, c => look(c, at))
      find(at)
      step(at)
      tickedAt = at
    },
    turn: ({ id, command, cwd }) => {
      const now = w.now()
      if (!isReady || isClosed || now - tickedAt > STALE_MS) return true
      const guess = costs().guess(command, cwd)
      if (!guess.isHeavy) return true
      const turn = turns.get(id) ?? { id, cost: guess.cost, since: now, askedAt: now }
      turns.set(id, { ...turn, askedAt: now })
      const isFirst = waiting(now)[0]?.id === id
      const hasRoom = isFirst && fits(turn.cost, [...commands.values(), ...reserved.map(asRunning)], budget, memoryNow(), now)
      const isLate = now - turn.since >= LONGEST_WAIT_MS
      if (!hasRoom && !isLate) return false
      turns.delete(id)
      reserved.push({ text: command.trim(), cost: turn.cost, at: now })
      setBusy(true)
      if (now > turn.since) w.log.info('heavy command waited its turn', { id, ms: now - turn.since, late: !hasRoom })
      return true
    },
    close: () => {
      if (isClosed) return
      isClosed = true
      try {
        letAllRun()
        save()
      } catch (err) {
        warnOnce(w.log, 'load not let go', err)
      }
    },
  }
}

import { type Logger, warnOnce } from '../../core/log.ts'
import { type Budget, type Memory, type Running, budgetOf, fits, isHeavy, isWorking, nextStep } from './balance.ts'
import { type Cost, type CostBook, costBook } from './cost.ts'
import { type Group, type Groups, Weight } from './groups.ts'

const PANES_MS = 3000
const RETRY_MS = 60_000
const SAVE_MS = 60_000
const TURN_LEFT_MS = 3000
const RESERVED_MS = 3000
const LONGEST_WAIT_MS = 5 * 60_000
const SMOOTH = 0.5
const RECENT_MS = 10_000
const IDLE_CORES = 0.05

type Command = Running & { group: Group; text: string; cwd: string; seenAt: number; wanted: number; looks: number; mostMemory: number }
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
  cantLimit: () => void
  log: Logger
  now: () => number
}

type Balancer = {
  tick: () => Promise<void>
  turn: (asked: { id: string; command: string; cwd: string }) => boolean
  close: () => void
}

const SHELL = /(?:^|\/)(?:ba|z|da|k|fi)?sh$/
const EVALED = /\beval '((?:[^']|'"'"'|'\\'')*)'/

function commandIn(argv: readonly string[]): string {
  const shell = argv.findIndex(a => SHELL.test(a))
  const flag = shell < 0 ? -1 : argv.findIndex((a, i) => i > shell && /^-\w*c$/.test(a))
  const script = flag < 0 ? undefined : argv.slice(flag + 1).find(a => !a.startsWith('-'))
  if (!script) return argv.join(' ').trim()
  return (EVALED.exec(script)?.[1].replace(/'"'"'|'\\''/g, "'") ?? script).trim()
}

export function createBalancer(w: BalancerWorld): Balancer {
  const budget: Budget = budgetOf(w.cores, w.memory)
  const commands = new Map<string, Command>()
  const turns = new Map<string, Turn>()
  let reserved: Reserved[] = []
  let book: CostBook | null = null
  let isReady = false
  let isLookedAt = false
  let isClosed = false
  let isBusy: boolean | null = null
  let isChanged = false
  let triedAt = Number.NEGATIVE_INFINITY
  let adoptedAt = Number.NEGATIVE_INFINITY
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
    w.keep(book.saved())
    isChanged = false
  }

  function pausedBy(c: Command, now: number): number {
    return c.pausedMs + (c.pausedAt === null ? 0 : now - c.pausedAt)
  }

  function setPaused(c: Command, isPaused: boolean, now: number): void {
    w.groups.setPaused(c.group.path, isPaused)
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
      if (use) learn(c, now)
      w.groups.remove(c.group.path)
      commands.delete(c.id)
      return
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
    if (c.isHeavy || !isHeavy(c, budget)) return
    c.isHeavy = true
    w.groups.setWeight(c.group.path, Weight.Heavy)
  }

  function add(group: Group, text: string, cwd: string, now: number): void {
    const guess = text ? costs().guess(text, cwd) : null
    const use = w.groups.use(group.path)
    commands.set(group.path, {
      id: group.path, group, text, cwd, startedAt: group.startedAt, seenAt: now,
      cores: 0, recent: 0, wanted: 0, looks: 0, memory: use?.memory ?? 0, mostMemory: use?.memory ?? 0, seconds: use?.seconds ?? 0,
      isHeavy: false, expected: guess?.isHeavy ? guess.cost : null, pausedAt: use?.isPaused ? now : null, pausedMs: 0,
    })
    const at = reserved.findIndex(r => r.text === text)
    if (at >= 0) reserved.splice(at, 1)
  }

  function find(now: number): void {
    each(w.groups.agents(), a => a.path, agent => {
      for (const g of w.groups.commands(agent.path)) if (!commands.has(g.path)) add(g, '', '', now)
      each(w.groups.started(agent), s => String(s.pid), s => {
        const group = w.groups.take(agent.path, s, now)
        if (group) add(group, commandIn(s.argv), s.cwd, now)
      })
    })
  }

  async function adopt(now: number): Promise<void> {
    if (now - adoptedAt < PANES_MS) return
    adoptedAt = now
    for (const pid of await w.agentPids()) if (!isClosed) await w.groups.adopt(pid)
  }

  async function start(now: number): Promise<boolean> {
    if (isReady) return true
    if (now - triedAt < RETRY_MS) return false
    const isFirst = triedAt === Number.NEGATIVE_INFINITY
    triedAt = now
    w.markOn(true)
    isReady = await w.groups.ready(true)
    if (isReady) w.log.info('agents’ load limited', { ...budget })
    else if (isFirst) w.cantLimit()
    return isReady
  }

  function letAllRun(): void {
    const now = w.now()
    each([...commands.values()].filter(c => c.pausedAt !== null), c => c.id, c => setPaused(c, false, now))
    setBusy(false)
  }

  async function end(): Promise<void> {
    if (!isReady && isLookedAt) return
    isLookedAt = true
    triedAt = Number.NEGATIVE_INFINITY
    if (!w.isLeftOn()) return
    find(w.now())
    letAllRun()
    each([...commands.values()], c => c.id, c => w.groups.setWeight(c.group.path, Weight.Fresh))
    commands.clear()
    turns.clear()
    reserved = []
    save()
    isReady = false
    if (!(await w.groups.ready(false))) return
    w.markOn(false)
    w.log.info('agents’ load no longer limited', {})
  }

  const waiting = (now: number): Turn[] => {
    for (const [id, t] of turns) if (now - t.askedAt > TURN_LEFT_MS) turns.delete(id)
    return [...turns.values()]
  }
  const asRunning = (r: Reserved): Running => ({ id: r.text, startedAt: r.at, cores: 0, recent: 0, memory: 0, seconds: 0, isHeavy: false, expected: r.cost, pausedAt: null, pausedMs: 0 })

  function step(now: number): void {
    const next = nextStep([...commands.values()], budget, memoryNow(), now)
    const c = commands.get(next.pause ?? next.resume ?? '')
    if (c) setPaused(c, next.pause !== undefined, now)
    reserved = reserved.filter(r => now - r.at < RESERVED_MS)
    setBusy(reserved.length > 0 || [...commands.values()].some(x => isWorking(x, budget, now)))
    if (now - savedAt >= SAVE_MS) save()
  }

  return {
    tick: async () => {
      if (isClosed) return
      if (!w.isOn()) return end()
      const now = w.now()
      if (!(await start(now)) || isClosed) return
      await adopt(now)
      if (isClosed) return
      const at = w.now()
      each([...commands.values()], c => c.id, c => look(c, at))
      find(at)
      step(at)
    },
    turn: ({ id, command, cwd }) => {
      if (!isReady || isClosed) return true
      const now = w.now()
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

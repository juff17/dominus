import { randomBytes } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { type Agent, AgentState } from './classify.ts'
import type { Host } from './coders/host.ts'
import { byId } from './owner.ts'
import { plainScreen, promptBox } from './screen.ts'
import { brief } from '../core/plain.ts'
import type { RunResult } from '../core/proc.ts'
import type { Tmux } from '../core/tmux.ts'

const SENT_MS = 30_000
const READY_MS = 10_000
const LOOK_MS = 250
const CLIENT = ['-x', '160', '-y', '50']

export type NudgeWorld = {
  tabs: Tmux
  hidden: Tmux
  host?: Host
  claude: () => string
  isMoving: (id: string) => boolean
  sentMs?: number
  readyMs?: number
}
export type Clients = Omit<NudgeWorld, 'isMoving'>
export const Nudged = { Sent: 'sent', Busy: 'busy', Failed: 'failed', NoWay: 'no way' } as const
export type Nudged = { how: (typeof Nudged)[keyof typeof Nudged]; err: string }

export type Reached = Pick<Agent, 'id' | 'jobId' | 'cwd' | 'pane' | 'coder'>

const sent: Nudged = { how: Nudged.Sent, err: '' }
const failed = (err: string): Nudged => ({ how: Nudged.Failed, err })

const RULE = /^\s*─{8,}/
export function isPromptEmpty(screen: string): boolean {
  const lines = plainScreen(screen).split('\n')
  const last = lines.findLastIndex(l => /^\s*❯/.test(l))
  return last > 0 && RULE.test(lines[last - 1]) && promptBox(screen)?.typed === ''
}

const unwrapped = (text: string): string => text.replace(/\s+/g, '')
export const showsText = (screen: string, text: string): boolean => unwrapped(plainScreen(screen)).includes(unwrapped(text))

async function isSoon(ms: number, isSo: () => boolean | Promise<boolean>): Promise<boolean> {
  const until = performance.now() + ms
  while (performance.now() < until) {
    if (await isSo()) return true
    await sleep(LOOK_MS)
  }
  return false
}

export const movedSince =
  (agents: () => readonly Agent[], at: number) =>
  (id: string): boolean => {
    const now = byId(agents(), id)
    return !!now && !now.stopped && (now.state === AgentState.Working || now.state === AgentState.Needs || now.since > at)
  }

const isSent = (w: NudgeWorld, id: string): Promise<boolean> => isSoon(w.sentMs ?? SENT_MS, () => w.isMoving(id))

async function inClient(w: Clients, a: Reached, args: string[], use: (pane: string) => Promise<Nudged>): Promise<Nudged> {
  const name = `carry-on-${randomBytes(4).toString('hex')}`
  const made = await w.hidden('-f', '/dev/null', 'new-session', '-d', '-s', name, ...CLIENT, ...(a.cwd ? ['-c', a.cwd] : []), '--', w.claude(), ...args)
  if (!made.ok) return failed(brief(made.err))
  try {
    return await use(`=${name}:`)
  } finally {
    await w.hidden('kill-session', '-t', `=${name}`)
  }
}

const throughClient = (w: NudgeWorld, a: Reached, prompt: string): Promise<Nudged> =>
  inClient(w, a, ['--resume', a.id, prompt], async pane => {
    if (await isSent(w, a.id)) return sent
    const screen = await w.hidden('capture-pane', '-p', '-t', pane)
    return failed(brief(screen.out.split('\n').map(l => l.trim()).filter(Boolean).join(' ')) || 'Claude Code did not take the message')
  })

type Keyboard = { capture: () => Promise<RunResult>; type: (text: string) => Promise<RunResult>; enter: () => Promise<RunResult> }

const paneKeys = (tmux: Tmux, pane: string): Keyboard => ({
  capture: () => tmux('capture-pane', '-e', '-p', '-t', pane),
  type: text => tmux('send-keys', '-t', pane, '-l', text),
  enter: () => tmux('send-keys', '-t', pane, 'Enter'),
})

const hostKeys = (host: Host, jobId: string): Keyboard => ({
  capture: () => host.capture(jobId),
  type: text => host.type(jobId, text),
  enter: () => host.answer(jobId, 'Enter'),
})

async function typeCommand(w: Clients, keys: Keyboard, command: string, isDone: (screen: string) => boolean): Promise<Nudged> {
  const shows = (ms: number, isSo: (screen: string) => boolean) =>
    isSoon(ms, async () => {
      const screen = await keys.capture()
      return screen.ok && isSo(screen.out)
    })
  const readyMs = w.readyMs ?? READY_MS
  if (!(await shows(readyMs, isPromptEmpty))) return { how: Nudged.Busy, err: 'its prompt box was not empty' }
  const typed = await keys.type(command)
  if (!typed.ok) return failed(brief(typed.err))
  if (!(await shows(readyMs, screen => !isPromptEmpty(screen) && showsText(screen, command)))) return failed('Claude Code did not show the command')
  const entered = await keys.enter()
  if (!entered.ok) return failed(brief(entered.err))
  return (await shows(w.sentMs ?? SENT_MS, isDone)) ? sent : failed('Claude Code did not finish the command')
}

export function runCommand(w: Clients, a: Reached, command: string, isDone: (screen: string) => boolean): Promise<Nudged> {
  if (a.coder) return Promise.resolve({ how: Nudged.NoWay, err: 'not a Claude Code session' })
  if (a.jobId && w.host?.has(a.jobId)) return typeCommand(w, hostKeys(w.host, a.jobId), command, isDone)
  if (a.jobId) return inClient(w, a, ['attach', a.jobId], pane => typeCommand(w, paneKeys(w.hidden, pane), command, isDone))
  if (a.pane) return typeCommand(w, paneKeys(w.tabs, a.pane.pane), command, isDone)
  return Promise.resolve({ how: Nudged.NoWay, err: 'its terminal is not one Dominus runs' })
}

async function throughTab(w: NudgeWorld, a: Reached, pane: string, prompt: string): Promise<Nudged> {
  const screen = await w.tabs('capture-pane', '-e', '-p', '-t', pane)
  if (!screen.ok) return failed(brief(screen.err))
  if (!isPromptEmpty(screen.out)) return { how: Nudged.Busy, err: '' }
  const typed = await w.tabs('send-keys', '-t', pane, '-l', prompt)
  if (!typed.ok) return failed(brief(typed.err))
  const entered = await w.tabs('send-keys', '-t', pane, 'Enter')
  if (!entered.ok) return failed(brief(entered.err))
  return (await isSent(w, a.id)) ? sent : failed('Claude Code did not take the message')
}

async function throughHost(w: NudgeWorld, a: Reached, host: Host, jobId: string, prompt: string): Promise<Nudged> {
  const screen = await host.capture(jobId)
  if (!screen.ok) return failed(brief(screen.err))
  if (!isPromptEmpty(screen.out)) return { how: Nudged.Busy, err: '' }
  const sentRes = await host.send(jobId, prompt)
  if (!sentRes.ok) return failed(brief(sentRes.err))
  return (await isSent(w, a.id)) ? sent : failed('Claude Code did not take the message')
}

export function nudge(w: NudgeWorld, a: Reached, prompt: string): Promise<Nudged> {
  if (a.coder) return Promise.resolve({ how: Nudged.NoWay, err: '' })
  if (a.jobId && w.host?.has(a.jobId)) return throughHost(w, a, w.host, a.jobId, prompt)
  if (a.jobId) return throughClient(w, a, prompt)
  if (a.pane) return throughTab(w, a, a.pane.pane, prompt)
  return Promise.resolve({ how: Nudged.NoWay, err: '' })
}

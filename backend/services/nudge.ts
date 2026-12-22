import { randomBytes } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Agent } from '../agents/classify.ts'
import type { Host } from '../agents/coders/host.ts'
import { brief } from '../core/plain.ts'
import type { Tmux } from '../core/tmux.ts'

const SENT_MS = 30_000
const LOOK_MS = 250
const CLIENT = ['-x', '160', '-y', '50']

export type NudgeWorld = {
  tabs: Tmux
  hidden: Tmux
  host?: Host
  claude: string
  isMoving: (id: string) => boolean
  sentMs?: number
}
export const Nudged = { Sent: 'sent', Busy: 'busy', Failed: 'failed', NoWay: 'no way' } as const
export type Nudged = { how: (typeof Nudged)[keyof typeof Nudged]; err: string }

type Reached = Pick<Agent, 'id' | 'jobId' | 'cwd' | 'pane' | 'coder'>

const sent: Nudged = { how: Nudged.Sent, err: '' }
const failed = (err: string): Nudged => ({ how: Nudged.Failed, err })

const RULE = /^\s*─{8,}/
export function isPromptEmpty(screen: string): boolean {
  const lines = screen.split('\n')
  const at = lines.findLastIndex(l => /^\s*❯/.test(l))
  return at > 0 && /^\s*❯\s*$/.test(lines[at]) && RULE.test(lines[at - 1]) && RULE.test(lines[at + 1] ?? '')
}

async function isSent(w: NudgeWorld, id: string): Promise<boolean> {
  const until = performance.now() + (w.sentMs ?? SENT_MS)
  while (performance.now() < until) {
    if (w.isMoving(id)) return true
    await sleep(LOOK_MS)
  }
  return false
}

async function throughClient(w: NudgeWorld, a: Reached, prompt: string): Promise<Nudged> {
  const name = `carry-on-${randomBytes(4).toString('hex')}`
  const made = await w.hidden('-f', '/dev/null', 'new-session', '-d', '-s', name, ...CLIENT, ...(a.cwd ? ['-c', a.cwd] : []), '--', w.claude, '--resume', a.id, prompt)
  if (!made.ok) return failed(brief(made.err))
  try {
    if (await isSent(w, a.id)) return sent
    const screen = await w.hidden('capture-pane', '-p', '-t', `=${name}:`)
    return failed(brief(screen.out.split('\n').map(l => l.trim()).filter(Boolean).join(' ')) || 'Claude Code did not take the message')
  } finally {
    await w.hidden('kill-session', '-t', `=${name}`)
  }
}

async function throughTab(w: NudgeWorld, a: Reached, pane: string, prompt: string): Promise<Nudged> {
  const screen = await w.tabs('capture-pane', '-p', '-t', pane)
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

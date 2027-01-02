import type { BackgroundCommand, ChatItem, Subagent, Task } from '../../../../../backend/services/chat/items.ts'
import { SubagentState, TaskState, isUnfinished } from '../../../../../backend/services/chat/kinds.ts'
import type { Got } from '../../endpoints.ts'

export type Page = Got<'GET /v1/agents/{agentId}/chat'>
export type ToolItem = Extract<ChatItem, { kind: 'tool' }>
export type Talk = { version: string; items: readonly ChatItem[]; hasOlder: boolean; running: readonly ChatItem[]; queued: readonly { text: string; images: number }[]; undelivered: readonly Undelivered[]; tasks: readonly Task[]; agents: readonly Subagent[]; commands: readonly BackgroundCommand[]; mode: string; model: string; effort: string }
export type Undelivered = Page['undelivered'][number]
export type Block = { kind: 'agents'; n: number; agents: readonly Subagent[] } | { kind: 'tools'; n: number; tools: readonly ToolItem[] } | { kind: 'item'; n: number; item: Exclude<ChatItem, ToolItem> } | { kind: 'asked'; n: number; tool: ToolItem } | { kind: 'undelivered'; n: number; sent: Undelivered }

export const NO_TALK: Talk = { version: '', items: [], hasOlder: false, running: [], queued: [], undelivered: [], tasks: [], agents: [], commands: [], mode: '', model: '', effort: '' }

export function merged(was: Talk, page: Page): Talk {
  const rest = { version: page.version, running: page.running, queued: page.queued, undelivered: page.undelivered, tasks: page.tasks, agents: page.agents, commands: page.commands, mode: page.mode, model: page.model, effort: page.effort }
  if (page.isWhole) return { ...rest, items: page.items, hasOlder: page.hasOlder }
  if (!page.items.length) return { ...rest, items: was.items, hasOlder: was.hasOlder }
  const byPlace = new Map(was.items.map(i => [i.n, i]))
  const first = was.items[0]?.n ?? 0
  for (const i of page.items) if (i.n >= first) byPlace.set(i.n, i)
  return { ...rest, items: [...byPlace.values()].sort((a, b) => a.n - b.n), hasOlder: was.hasOlder }
}

export const withOlder = (was: Talk, page: Page): Talk => ({ ...was, items: [...page.items.filter(i => i.n < (was.items[0]?.n ?? Number.POSITIVE_INFINITY)), ...was.items], hasOlder: page.hasOlder })

const KEPT_ITEMS = 80
const KEPT_BLOCKS = 60
const sizeOf = (b: Block): number => (b.kind === 'tools' ? b.tools.length : b.kind === 'agents' ? b.agents.length : 1)
const countIn = (blocks: readonly Block[]): number => blocks.reduce((n, b) => n + sizeOf(b), 0)

export function keptFrom(blocks: readonly Block[]): number | null {
  let at = blocks.length
  let kept = 0
  while (at > 0 && (kept < KEPT_ITEMS || blocks.length - at < KEPT_BLOCKS)) kept += countIn(blocks.slice(--at, at + 1))
  return countIn(blocks.slice(0, at)) < KEPT_ITEMS ? null : (blocks[at]?.n ?? null)
}

export const withoutFar = (was: Talk, from: number): Talk => ({ ...was, items: was.items.filter(i => i.n >= from), hasOlder: true })

export function blocksOf(items: readonly ChatItem[]): Block[] {
  const out: Block[] = []
  for (const item of items) {
    const last = out.at(-1)
    if (item.kind !== 'tool') out.push({ kind: 'item', n: item.n, item })
    else if (item.questions.length) out.push({ kind: 'asked', n: item.n, tool: item })
    else if (item.agent) {
      if (last?.kind === 'agents') out[out.length - 1] = { ...last, agents: [...last.agents, item.agent] }
      else out.push({ kind: 'agents', n: item.n, agents: [item.agent] })
    } else if (last?.kind === 'tools') out[out.length - 1] = { ...last, tools: [...last.tools, item] }
    else out.push({ kind: 'tools', n: item.n, tools: [item] })
  }
  return out
}

export function withUndelivered(blocks: readonly Block[], undelivered: readonly Undelivered[], hasOlder: boolean): Block[] {
  const out = [...blocks]
  for (const sent of undelivered) {
    const at = out.findLastIndex(b => b.n < sent.n) + 1
    if (at > 0 || !hasOlder) out.splice(at, 0, { kind: 'undelivered', n: sent.n, sent })
  }
  return out
}

export const MOST_LISTED = 5

export function tasksShown(tasks: readonly Task[]): readonly Task[] {
  if (tasks.length <= MOST_LISTED) return tasks
  const doing = tasks.findIndex(x => x.state === TaskState.Doing)
  const next = doing >= 0 ? doing : tasks.findIndex(x => x.state === TaskState.Todo)
  const from = next < 0 ? tasks.length : Math.max(0, next - 1)
  return tasks.slice(Math.min(from, tasks.length - MOST_LISTED)).slice(0, MOST_LISTED)
}

export const inState = (agents: readonly Subagent[], state: Subagent['state']): Subagent[] => agents.filter(x => x.state === state)

export const workingFirst = (agents: readonly Subagent[]): Subagent[] => [...inState(agents, SubagentState.Working), ...inState(agents, SubagentState.Waiting), ...agents.filter(x => !isUnfinished(x.state)).sort((a, b) => b.endedAt - a.endedAt)]

const stopped = (x: Subagent): Subagent => (isUnfinished(x.state) ? { ...x, state: SubagentState.Stopped } : x)

export const halted = (talk: Talk): Talk => ({ ...talk, commands: [], agents: talk.agents.map(stopped), items: talk.items.map(i => (i.kind === 'tool' && i.agent ? { ...i, agent: stopped(i.agent) } : i)) })

export function latestOf(talk: Talk, x: Subagent): Subagent {
  const item = talk.items.find(i => i.kind === 'tool' && i.agent?.id === x.id)
  return talk.agents.find(y => y.id === x.id) ?? (item?.kind === 'tool' && item.agent ? item.agent : x)
}

export const openGroup = (blocks: readonly Block[], isBusy: boolean): number => (isBusy ? (blocks.findLast(b => b.kind === 'tools')?.n ?? -1) : -1)

const DID: Record<string, readonly [did: string, one: string, many: string]> = {
  Read: ['read', 'file', 'files'],
  Edit: ['edited', 'file', 'files'],
  Bash: ['ran', 'command', 'commands'],
  Grep: ['ran', 'search', 'searches'],
  Agent: ['started', 'agent', 'agents'],
  Skill: ['used', 'skill', 'skills'],
  WebFetch: ['read', 'page', 'pages'],
  WebSearch: ['ran', 'web search', 'web searches'],
}
const SAME: Record<string, string> = { Write: 'Edit', NotebookEdit: 'Edit', Glob: 'Grep', Task: 'Agent' }
const OTHER = ['used', 'tool', 'tools'] as const
const BY_FILE = new Set(['Read', 'Edit'])

export function summary(tools: readonly ToolItem[]): string {
  const kinds = new Map<string, Set<string>>()
  for (const x of tools) {
    const name = SAME[x.name] ?? x.name
    const kind = Object.hasOwn(DID, name) ? name : ''
    const seen = kinds.get(kind) ?? new Set()
    kinds.set(kind, seen.add(BY_FILE.has(kind) ? x.what : String(x.n)))
  }
  const parts = [...kinds].map(([kind, seen]) => {
    const [did, one, many] = DID[kind] ?? OTHER
    return `${did} ${seen.size} ${seen.size === 1 ? one : many}`
  })
  const text = parts.join(', ')
  return text.charAt(0).toUpperCase() + text.slice(1)
}

export type Sending = { id: number; text: string; images: number; after: number }

export const isArrived = (s: Sending, talk: Talk): boolean =>
  talk.queued.some(q => q.text === s.text) || talk.items.some(i => i.kind === 'you' && i.n > s.after && [i.command, i.text].filter(Boolean).join(' ').trim() === s.text)

export type Unsent = { text: string; images: readonly string[] }

export function pickedUp<T extends { n: number; path: string }>({ text, images }: Unsent, kept: readonly T[]): { text: string; images: T[] } {
  const found = images.flatMap((path, i) => kept.filter(k => k.path === path).slice(0, 1).map(k => ({ ...k, n: i + 1 })))
  if (found.length === images.length) return { text, images: found }
  return { text: [text, ...images.map((path, i) => `[Image #${i + 1}] is ${path}`)].filter(Boolean).join('\n'), images: [] }
}

export type Picked = { picks: readonly number[]; other: string; isOther: boolean }
export const NOTHING_PICKED: Picked = { picks: [], other: '', isOther: false }

export function toggled(was: Picked, i: number, isMany: boolean): Picked {
  if (!isMany) return { ...was, picks: [i], isOther: false }
  return { ...was, picks: was.picks.includes(i) ? was.picks.filter(p => p !== i) : [...was.picks, i].sort((a, b) => a - b) }
}

export const withOther = (was: Picked, isMany: boolean): Picked => (isMany ? { ...was, isOther: !was.isOther } : { ...was, picks: [], isOther: true })
export const isPicked = (p: Picked): boolean => (p.isOther ? p.other.trim() !== '' : p.picks.length > 0)
export const givenOf = (p: Picked): { picks: number[]; other: string } => ({ picks: [...p.picks], other: p.isOther ? p.other.trim().replace(/\s*\n\s*/g, ' ') : '' })

const MODE_NAMES: Record<string, string> = { default: 'Asks first', auto: 'Auto mode', acceptEdits: 'Accepts edits', plan: 'Plan mode', bypassPermissions: 'No permission checks', dontAsk: 'Never asks' }
export const modeName = (mode: string): string => MODE_NAMES[mode] ?? ''

export type Limit = { n: number; title: string; resets: string }

export function limitOf(items: readonly ChatItem[]): Limit | null {
  const last = items.findLast(i => i.kind !== 'notice' || i.isLimit === true)
  if (last?.kind !== 'notice') return null
  const window = /hit your (?:([\w-]+) )?limit/i.exec(last.text)?.[1] ?? 'usage'
  const resets = /\bresets? (.+?)\.?$/i.exec(last.text.trim())?.[1] ?? ''
  return { n: last.n, title: `${window[0].toUpperCase()}${window.slice(1)} limit reached`, resets: resets && `Resets ${resets}.` }
}

export const SWITCH_MODES = ['default', 'acceptEdits', 'auto'] as const
export type SwitchMode = (typeof SWITCH_MODES)[number]

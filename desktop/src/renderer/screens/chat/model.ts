import type { ChatItem } from '../../../../../backend/services/chat/items.ts'
import type { Got } from '../../endpoints.ts'

export type Page = Got<'GET /v1/agents/{agentId}/chat'>
export type ToolItem = Extract<ChatItem, { kind: 'tool' }>
export type Talk = { version: string; items: readonly ChatItem[]; hasOlder: boolean; running: readonly ChatItem[]; queued: readonly { text: string; images: number }[]; mode: string }
export type Block = { kind: 'tools'; n: number; tools: readonly ToolItem[] } | { kind: 'item'; n: number; item: Exclude<ChatItem, ToolItem> } | { kind: 'asked'; n: number; tool: ToolItem }

export const NO_TALK: Talk = { version: '', items: [], hasOlder: false, running: [], queued: [], mode: '' }

export function merged(was: Talk, page: Page): Talk {
  const rest = { version: page.version, running: page.running, queued: page.queued, mode: page.mode }
  if (page.isWhole) return { ...rest, items: page.items, hasOlder: page.hasOlder }
  if (!page.items.length) return { ...rest, items: was.items, hasOlder: was.hasOlder }
  const byPlace = new Map(was.items.map(i => [i.n, i]))
  const first = was.items[0]?.n ?? 0
  for (const i of page.items) if (i.n >= first) byPlace.set(i.n, i)
  return { ...rest, items: [...byPlace.values()].sort((a, b) => a.n - b.n), hasOlder: was.hasOlder }
}

export const withOlder = (was: Talk, page: Page): Talk => ({ ...was, items: [...page.items.filter(i => i.n < (was.items[0]?.n ?? Number.POSITIVE_INFINITY)), ...was.items], hasOlder: page.hasOlder })

export function blocksOf(items: readonly ChatItem[]): Block[] {
  const out: Block[] = []
  for (const item of items) {
    const last = out.at(-1)
    if (item.kind !== 'tool') out.push({ kind: 'item', n: item.n, item })
    else if (item.questions.length) out.push({ kind: 'asked', n: item.n, tool: item })
    else if (last?.kind === 'tools') out[out.length - 1] = { ...last, tools: [...last.tools, item] }
    else out.push({ kind: 'tools', n: item.n, tools: [item] })
  }
  return out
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

import { own } from '../../core/own.ts'
import { monitorsOf, startedToWatch } from '../../agents/board.ts'
import type { Agent, Monitor } from '../../agents/classify.ts'
import { byId } from '../../agents/owner.ts'
import { AgentRole } from '../../agents/roles.ts'
import type { ForgeId } from '../../core/forge.ts'
import { HUB_PLUGIN, skillAt } from '../../core/hub-skills.ts'
import { prRef, sameUrl } from '../../core/pr-label.ts'
import type { AgentPr } from '../../clients/forge/agent-prs.ts'
import { watchedUrls } from './links.ts'
import { monitorUrl } from './rows.ts'
import { parsePrUrl } from '../../core/pr-url.ts'
import type { Opener } from '../../clients/forge/opened.ts'

export const Part = { Author: 'author', Reviewer: 'reviewer', Watcher: 'watcher' } as const
export type Part = (typeof Part)[keyof typeof Part]
export const FamilyState = { Open: 'open', Merged: 'merged', Closed: 'closed', Unknown: 'unknown' } as const
export type FamilyState = (typeof FamilyState)[keyof typeof FamilyState]

type FamilyAgent = { id: string; title: string; role: AgentRole | null; part: Part; isLive: boolean; isPast?: true }
export type PrFamily = { key: string; url: string; forge: ForgeId; repo: string; ref: string; title: string; state: FamilyState; ticket: string; agents: FamilyAgent[] }
export type KeptPr = AgentPr & { part: Part; state: FamilyState }

type Member = Pick<Agent, 'id' | 'formerIds' | 'title' | 'prompt' | 'monitors' | 'since' | 'watcher' | 'role'>
export type FamilySources = {
  prsOf: (a: Member) => readonly AgentPr[]
  keptOf: (id: string) => readonly KeptPr[]
  ticketsOf: (id: string) => readonly string[]
  openersOf: (url: string) => readonly Opener[]
  prOf: (url: string) => AgentPr | null
}

const REVIEW = new RegExp(`${skillAt('review')}|^/${HUB_PLUGIN}:check(?=\\s)`)
const HANDED_LINK = /^https?:\/\/\S+(?:\s--[a-z-]+)*\s--(?:fix|feedback)$/
const PR_LINK = /https?:\/\/[^\s"'<>]+/g

export function reviewUrl({ prompt, role }: Pick<Member, 'prompt' | 'role'>): string {
  const said = (prompt ?? '').trim()
  const [first = ''] = said.split('\n')
  if (!REVIEW.test(said) && !(role === AgentRole.Reviewer && HANDED_LINK.test(first))) return ''
  return (first.match(PR_LINK) ?? []).map(u => u.replace(/[.,;)]+$/, '')).find(u => parsePrUrl(u)) ?? ''
}

type OnPr = { url: string; part: Part; isPast: boolean }

function partsOf(a: Member, prs: readonly AgentPr[], kept: readonly KeptPr[]): Map<string, OnPr> {
  const parts = new Map<string, OnPr>()
  const add = (url: string, part: Part, isPast = false) => {
    const key = sameUrl(url)
    if (url && parsePrUrl(url) && !parts.has(key)) parts.set(key, { url, part, isPast })
  }
  const isWatcher = a.watcher || startedToWatch(a.prompt)
  if (!isWatcher) {
    add(reviewUrl(a), Part.Reviewer)
    for (const p of prs) add(p.url, Part.Author)
  }
  for (const url of watchedUrls(a)) add(url, Part.Watcher)
  for (const p of kept) {
    const part = isWatcher ? Part.Watcher : p.part
    add(p.url, part, part === Part.Watcher)
  }
  return parts
}

const PART_RANK: Record<Part, number> = { author: 0, reviewer: 1, watcher: 2 }
const ENDED_AS: Record<string, FamilyState> = { merged: FamilyState.Merged, closed: FamilyState.Closed }

const tagsOf = (m: Pick<Monitor, 'event' | 'history'>): string[] => [...m.history.flatMap(r => r.events.map(e => e.tag)), m.event?.tag ?? '']

function endedAs(key: string, members: readonly Member[], kept: readonly KeptPr[]): FamilyState {
  const said = monitorsOf(members)
    .filter(m => sameUrl(monitorUrl(m)) === key)
    .sort((a, b) => b.startedAt - a.startedAt)
    .flatMap(m => tagsOf(m).findLast(tag => own(ENDED_AS, tag)) ?? [])
  return own(ENDED_AS, said[0] ?? '') ?? kept.find(p => own(ENDED_AS, p.state))?.state ?? FamilyState.Unknown
}

export function prFamilies(agents: readonly Member[], from: FamilySources): PrFamily[] {
  const live = new Map(agents.map(a => [a.id, a]))
  const found = new Map<string, { url: string; pr: AgentPr | null; kept: KeptPr[]; members: Map<string, Omit<OnPr, 'url'>> }>()
  for (const a of agents) {
    const prs = from.prsOf(a)
    const kept = from.keptOf(a.id)
    for (const [key, { url, part, isPast }] of partsOf(a, prs, kept)) {
      const had = found.get(key) ?? { url, pr: null, kept: [], members: new Map<string, Omit<OnPr, 'url'>>() }
      had.pr ??= prs.find(p => sameUrl(p.url) === key) ?? null
      had.kept.push(...kept.filter(p => sameUrl(p.url) === key))
      had.members.set(a.id, { part, isPast })
      found.set(key, had)
    }
  }
  return [...found]
    .flatMap(([key, { url, pr: own, kept, members }]): PrFamily[] => {
      const openers = from.openersOf(url)
      const pr = own ?? from.prOf(url)
      const link = pr?.url ?? url
      const ref = parsePrUrl(link)
      if (!ref) return []
      const here = [...members].flatMap(([id, { part, isPast }]) => {
        const a = live.get(id)
        return a ? [{ a, part, isPast }] : []
      })
      for (const id of new Set(openers.map(o => o.session))) {
        const a = byId(agents, id)
        if (a && !here.some(m => m.a === a)) here.push({ a, part: Part.Author, isPast: false })
      }
      here.sort((x, y) => PART_RANK[x.part] - PART_RANK[y.part] || x.a.since - y.a.since)
      const gone = new Map(openers.filter(o => !byId(agents, o.session)).map(o => [o.session, o]))
      const ticket =
        openers.find(o => o.ticket)?.ticket ??
        here
          .filter(m => m.part !== Part.Watcher)
          .map(m => from.ticketsOf(m.a.id))
          .find(keys => keys.length === 1)?.[0] ??
        ''
      return [
        {
          key,
          url: link,
          forge: ref.forge,
          repo: ref.repo,
          ref: prRef(ref.forge, ref.number),
          title: pr?.title || openers.find(o => o.title)?.title || kept.find(p => p.title)?.title || '',
          state: pr ? FamilyState.Open : endedAs(key, here.map(m => m.a), kept),
          ticket,
          agents: [
            ...[...gone.values()].map(o => ({ id: o.session, title: o.agent, role: null, part: Part.Author, isLive: false })),
            ...here.map(({ a, part, isPast }) => ({ id: a.id, title: a.title, role: a.role ?? null, part, isLive: true, ...(isPast ? { isPast: true as const } : {}) })),
          ],
        },
      ]
    })
    .sort((a, b) => (a.key < b.key ? -1 : 1))
}

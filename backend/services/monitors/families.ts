import { monitorsOf, startedToWatch } from '../../agents/board.ts'
import type { Agent, Monitor } from '../../agents/classify.ts'
import type { AgentRole } from '../../agents/roles.ts'
import type { ForgeId } from '../../core/forge.ts'
import { HUB_PLUGIN, skillAt } from '../../core/hub-skills.ts'
import { prRef, sameUrl } from '../../core/pr-label.ts'
import type { AgentPr } from './agent-prs.ts'
import { watchedUrls } from './links.ts'
import { monitorUrl, parsePrUrl } from './rows.ts'

const Part = { Author: 'author', Reviewer: 'reviewer', Watcher: 'watcher' } as const
type Part = (typeof Part)[keyof typeof Part]
const FamilyState = { Open: 'open', Merged: 'merged', Closed: 'closed', Unknown: 'unknown' } as const
type FamilyState = (typeof FamilyState)[keyof typeof FamilyState]

type FamilyAgent = { id: string; title: string; role: AgentRole | null; part: Part; isLive: boolean }
export type PrFamily = { key: string; url: string; forge: ForgeId; repo: string; ref: string; title: string; state: FamilyState; ticket: string; agents: FamilyAgent[] }
export type Opener = { session: string; agent: string; ticket: string; title: string }

type Member = Pick<Agent, 'id' | 'title' | 'prompt' | 'monitors' | 'since' | 'watcher' | 'role'>
export type FamilySources = {
  prsOf: (a: Member) => readonly AgentPr[]
  ticketsOf: (id: string) => readonly string[]
  openersOf: (url: string) => readonly Opener[]
  prOf: (url: string) => AgentPr | null
}

const REVIEW = new RegExp(`${skillAt('review')}|^/${HUB_PLUGIN}:check(?=\\s)(?!.*\\s--test-only(?:\\s|$))`)
const PR_LINK = /https?:\/\/[^\s"'<>]+/g

export function reviewUrl(prompt: string | undefined): string {
  const said = (prompt ?? '').trim()
  if (!REVIEW.test(said)) return ''
  const [first = ''] = said.split('\n')
  return (first.match(PR_LINK) ?? []).map(u => u.replace(/[.,;)]+$/, '')).find(u => parsePrUrl(u)) ?? ''
}

function partsOf(a: Member, prs: readonly AgentPr[]): Map<string, { url: string; part: Part }> {
  const parts = new Map<string, { url: string; part: Part }>()
  const add = (url: string, part: Part) => {
    const key = sameUrl(url)
    if (url && parsePrUrl(url) && !parts.has(key)) parts.set(key, { url, part })
  }
  if (!a.watcher && !startedToWatch(a.prompt)) {
    add(reviewUrl(a.prompt), Part.Reviewer)
    for (const p of prs) add(p.url, Part.Author)
  }
  for (const url of watchedUrls(a)) add(url, Part.Watcher)
  return parts
}

const PART_RANK: Record<Part, number> = { author: 0, reviewer: 1, watcher: 2 }
const ENDED_AS: Record<string, FamilyState> = { merged: FamilyState.Merged, closed: FamilyState.Closed }

const tagsOf = (m: Pick<Monitor, 'event' | 'history'>): string[] => [...m.history.flatMap(r => r.events.map(e => e.tag)), m.event?.tag ?? '']

function endedAs(key: string, members: readonly Member[]): FamilyState {
  const said = monitorsOf(members)
    .filter(m => sameUrl(monitorUrl(m)) === key)
    .sort((a, b) => b.startedAt - a.startedAt)
    .flatMap(m => tagsOf(m).findLast(tag => ENDED_AS[tag]) ?? [])
  return ENDED_AS[said[0] ?? ''] ?? FamilyState.Unknown
}

export function prFamilies(agents: readonly Member[], from: FamilySources): PrFamily[] {
  const live = new Map(agents.map(a => [a.id, a]))
  const found = new Map<string, { url: string; pr: AgentPr | null; members: Map<string, Part> }>()
  for (const a of agents) {
    const prs = from.prsOf(a)
    for (const [key, { url, part }] of partsOf(a, prs)) {
      const had = found.get(key) ?? { url, pr: null, members: new Map<string, Part>() }
      had.pr ??= prs.find(p => sameUrl(p.url) === key) ?? null
      had.members.set(a.id, part)
      found.set(key, had)
    }
  }
  return [...found]
    .flatMap(([key, { url, pr: own, members }]): PrFamily[] => {
      const openers = from.openersOf(url)
      const pr = own ?? from.prOf(url)
      const link = pr?.url ?? url
      const ref = parsePrUrl(link)
      if (!ref) return []
      const here = [...members].flatMap(([id, part]) => {
        const a = live.get(id)
        return a ? [{ a, part }] : []
      })
      for (const id of new Set(openers.map(o => o.session))) {
        const a = live.get(id)
        if (a && !members.has(id)) here.push({ a, part: Part.Author })
      }
      here.sort((x, y) => PART_RANK[x.part] - PART_RANK[y.part] || x.a.since - y.a.since)
      const gone = new Map(openers.filter(o => !live.has(o.session)).map(o => [o.session, o]))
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
          title: pr?.title || openers.find(o => o.title)?.title || '',
          state: pr ? FamilyState.Open : endedAs(key, here.map(m => m.a)),
          ticket,
          agents: [
            ...[...gone.values()].map(o => ({ id: o.session, title: o.agent, role: null, part: Part.Author, isLive: false })),
            ...here.map(({ a, part }) => ({ id: a.id, title: a.title, role: a.role ?? null, part, isLive: true })),
          ],
        },
      ]
    })
    .sort((a, b) => (a.key < b.key ? -1 : 1))
}

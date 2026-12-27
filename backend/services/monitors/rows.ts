import { own } from '../../core/own.ts'
import { type Agent, AgentKind, AgentState, MonitorState } from '../../agents/classify.ts'
import { type StripMonitor, monitorsOf } from '../../agents/board.ts'
import { type Proposal, waitsOnYou } from '../../agents/proposals.ts'
import { sessionOf } from '../owner.ts'
import { ForgeId } from '../../core/forge.ts'
import { LONGEST_LINK, isProject, prRef, sameUrl } from '../../core/pr-label.ts'
import type { HostResult, Pr } from './forge.ts'
import { HUB_PLUGIN, skillAt } from '../../core/hub-skills.ts'
import { parsePipeTarget, targetLabel } from './pipelines.ts'

export { sameUrl }

export type PrRef = { forge: ForgeId; host: string; repo: string; number: number }

export function parsePrUrl(url: string): PrRef | null {
  if (url.length > LONGEST_LINK) return null
  const gh = /^https?:\/\/([^/]+)\/([^?#]+?)\/pull\/(\d+)/i.exec(url)
  if (gh) return !isProject(gh[2]) ? null : { forge: ForgeId.Gh, host: gh[1].toLowerCase(), repo: gh[2], number: Number(gh[3]) }
  const gl = /^https?:\/\/([^/]+)\/([^?#]+?)(?:\/-)?\/merge_requests\/(\d+)/i.exec(url)
  return gl && isProject(gl[2]) ? { forge: ForgeId.Gl, host: gl[1].toLowerCase(), repo: gl[2], number: Number(gl[3]) } : null
}

export function refLabel(forge: ForgeId, repo: string, number: number, me = ''): string {
  const shown = me && repo.toLowerCase().startsWith(`${me.toLowerCase()}/`) ? repo.slice(me.length + 1) : repo
  return `${shown} ${prRef(forge, number)}`
}

const PR_PROMPT = new RegExp(`/(?:${HUB_PLUGIN}:)?pr-babysit\\s+(https?://\\S+)`)
const trimUrl = (url: string): string => url.replace(/[.,;]+$/, '')
export const promptPrUrl = (prompt: string): string => trimUrl(PR_PROMPT.exec(prompt)?.[1] ?? '')
const LAST_TAGS: ReadonlySet<string> = new Set(['merged', 'closed', 'done', 'unwatched', 'busy', 'setup', 'auth'])

export function babysitting(agents: readonly Pick<Agent, 'prompt' | 'monitors' | 'stopped' | 'failed'>[]): string[] {
  return agents.flatMap(a => {
    const url = promptPrUrl(a.prompt)
    if (!url || a.stopped || a.failed) return []
    const last = a.monitors.reduce<Agent['monitors'][number] | null>((m, x) => (!m || x.startedAt > m.startedAt ? x : m), null)
    return last?.state === 'ended' && LAST_TAGS.has(last.event?.tag ?? '') ? [] : [url]
  })
}

export function monitorUrl(m: Pick<StripMonitor<Agent>, 'kind' | 'command'> & { agent: Pick<Agent, 'prompt'> }): string {
  if (kindOf(m) !== MonitorKind.Pr) return ''
  return trimUrl(/(?:watch_pr\.py|dominus-watch-pr)\s+['"]?(https?:\/\/[^\s'"]+)/.exec(m.command)?.[1] ?? promptPrUrl(m.agent.prompt))
}

export const words = (query: string): string[] => query.toLowerCase().trim().split(/\s+/).filter(Boolean)

export function hitsIn(text: string, ws: readonly string[]): number[] {
  const low = text.toLowerCase()
  const at = new Set<number>()
  for (const w of ws) {
    const i = low.indexOf(w)
    if (i < 0) continue
    const from = [...low.slice(0, i)].length
    for (let k = 0; k < [...w].length; k++) at.add(from + k)
  }
  return [...at].sort((a, b) => a - b)
}

export const matches = (fields: readonly string[], ws: readonly string[]): boolean => ws.every(w => fields.some(f => f.toLowerCase().includes(w)))

export const filtering = (query: string): boolean => words(query).length > 0

export const RunGroup = { Needs: 'needs', Watching: 'watching', Ended: 'ended' } as const
export type RunGroup = (typeof RunGroup)[keyof typeof RunGroup]
export const RUN_GROUPS: readonly RunGroup[] = [RunGroup.Needs, RunGroup.Watching, RunGroup.Ended]
export const MonitorKind = { Pr: 'pr', Pipe: 'pipe', Logs: 'logs', Other: 'other' } as const
export type MonitorKind = (typeof MonitorKind)[keyof typeof MonitorKind]

const StandIn = { Left: 'left', Gone: 'gone', Handed: 'handed' } as const
type StandIn = (typeof StandIn)[keyof typeof StandIn]

export type RunRow = {
  key: string
  m: StripMonitor<Agent>
  group: RunGroup
  kind: MonitorKind
  url: string
  forge: ForgeId | ''
  target: string
  pr: Pr | null
  pipeTarget: string
  match: string[]
  hit: number[]
  waits: Proposal[]
  handed: Proposal[]
  standIn?: StandIn
}

const GROUP: Record<MonitorState, RunGroup> = { action: RunGroup.Needs, watching: RunGroup.Watching, stale: RunGroup.Watching, ended: RunGroup.Ended }
const KIND: Record<string, MonitorKind> = { 'pr-babysit': MonitorKind.Pr, 'log-watcher': MonitorKind.Logs }
const SKILL_KIND: [RegExp, MonitorKind][] = [
  [new RegExp(skillAt('pr-babysit')), MonitorKind.Pr],
  [new RegExp(skillAt('log-watcher')), MonitorKind.Logs],
]

const BABYSIT_PROMPT = new RegExp(`${skillAt('pr-babysit')}\\s+(\\S+)`)
const WATCH_COMMAND = /dominus-watch-pr\s+['"]?([^\s'"]+)/
const pipeOnly = (target: string | undefined): string => (target && parsePipeTarget(target) ? target : '')
export const pipeTargetOf = (prompt: string, command = ''): string => pipeOnly((WATCH_COMMAND.exec(command) ?? BABYSIT_PROMPT.exec(prompt.trim()))?.[1])

type Kinded = Pick<StripMonitor<Agent>, 'kind'> & { command?: string; agent: Pick<Agent, 'prompt'> }
export function kindOf(m: Kinded): MonitorKind {
  const kind = own(KIND, m.kind) ?? SKILL_KIND.find(([re]) => re.test(m.agent.prompt.trim()))?.[1] ?? MonitorKind.Other
  return kind === MonitorKind.Pr && pipeTargetOf(m.agent.prompt, m.command) ? MonitorKind.Pipe : kind
}

export const matchUrl = (url: string): string => sameUrl(url)
export const matchTarget = (target: string): string => `target:${target.trim().toLowerCase()}`
export const matchName = (name: string): string => `name:${name}`
const RANK: Record<MonitorState, number> = { action: 0, watching: 1, stale: 2, ended: 3 }

export function prIndex(hosts: readonly HostResult[]): Map<string, { pr: Pr; me: string }> {
  return new Map(hosts.flatMap(h => h.prs.map(pr => [sameUrl(pr.url), { pr, me: h.me }] as const)))
}

export function monitorFor<M extends StripMonitor<Agent>>(p: Proposal, agents: readonly Agent[], monitors: readonly M[]): M | null {
  const a = sessionOf(p, agents)
  if (!a) return null
  const own = monitors.filter(m => m.agent.id === a.id)
  const url = p.pr?.url ? sameUrl(p.pr.url) : ''
  return own.find(m => url && sameUrl(monitorUrl(m)) === url) ?? own.find(m => m.kind === 'pr-babysit') ?? own[0] ?? null
}

type Alone = { standIn: StandIn; agent: Agent | null; ps: Proposal[] }

function placeProposals(proposals: readonly Proposal[], agents: readonly Agent[], monitors: readonly StripMonitor<Agent>[]) {
  const waits = new Map<string, Proposal[]>()
  const handed = new Map<string, Proposal[]>()
  const alone = new Map<string, Alone>()
  for (const p of proposals) {
    if (p.status === 'scheduled') continue
    const m = monitorFor(p, agents, monitors)
    if (m) {
      const to = waitsOnYou(p) ? waits : handed
      to.set(m.key, [...(to.get(m.key) ?? []), p])
      continue
    }
    const agent = sessionOf(p, agents) ?? null
    const key = agent ? `left:${agent.id}` : `gone:${p.pr?.url ? sameUrl(p.pr.url) : p.id}`
    const had = alone.get(key)
    if (had) had.ps.push(p)
    else alone.set(key, { standIn: agent ? StandIn.Left : StandIn.Gone, agent, ps: [p] })
  }
  return { waits, handed, alone }
}

function unknownSession(p: Proposal, at: number): Agent {
  return {
    id: '',
    pid: 0,
    kind: AgentKind.Bg,
    title: p.title ?? p.id,
    repo: p.pr?.repo ?? '',
    worktree: '',
    cwd: '',
    branch: '',
    state: AgentState.Needs,
    need: null,
    via: '',
    cmd: '',
    since: at,
    stateSince: at,
    prompt: '',
    ctx: 0,
    model: '',
    jobId: null,
    pane: null,
    monitor: false,
    monitors: [],
  }
}

type PrIndex = ReturnType<typeof prIndex>

function prName(ref: PrRef, url: string, index: PrIndex): { target: string; pr: Pr | null } {
  const known = index.get(sameUrl(url))
  if (known) return { target: refLabel(known.pr.forge, known.pr.repo, known.pr.number, known.me), pr: known.pr }
  return { target: refLabel(ref.forge, ref.repo.split('/').at(-1) ?? ref.repo, ref.number), pr: null }
}

function standInRow(key: string, { standIn: was, agent, ps }: Alone, index: PrIndex): RunRow {
  const first = ps[0]
  const waits = ps.filter(waitsOnYou)
  const standIn: StandIn = waits.length || was === StandIn.Gone ? was : StandIn.Handed
  const at = Math.max(0, ...ps.map(p => p.at ?? 0))
  const url = first.pr?.url ?? ''
  const ref = url ? parsePrUrl(url) : null
  const named = ref ? prName(ref, url, index) : null
  const target = named?.target || `${first.pr?.repo ?? ''} ${first.pr?.ref ?? ''}`.trim() || (first.title ?? first.id)
  const left = standIn === StandIn.Left
  const m: StripMonitor<Agent> = {
    key,
    task: '',
    description: first.title ?? '',
    kind: 'pr-babysit',
    command: '',
    state: waits.length ? MonitorState.Action : left ? MonitorState.Ended : MonitorState.Watching,
    busy: false,
    event: null,
    startedAt: at,
    ended: left ? { reason: '', at } : null,
    history: [],
    agent: agent ?? unknownSession(first, at),
  }
  return {
    key,
    m,
    group: waits.length ? RunGroup.Needs : left ? RunGroup.Ended : RunGroup.Watching,
    kind: MonitorKind.Pr,
    url,
    forge: ref?.forge ?? '',
    target,
    pr: named?.pr ?? null,
    pipeTarget: '',
    match: [],
    hit: [],
    waits,
    handed: ps.filter(p => !waitsOnYou(p)),
    standIn,
  }
}

export function runRows(agents: readonly Agent[], hosts: readonly HostResult[], query = '', proposals: readonly Proposal[] = []): RunRow[] {
  const index = prIndex(hosts)
  const ws = words(query)
  const monitors = monitorsOf(agents)
  const { waits, handed, alone } = placeProposals(proposals, agents, monitors)
  const rows: RunRow[] = []
  for (const m of monitors) {
    const kind = kindOf(m)
    const pipeTarget = kind === MonitorKind.Pipe ? pipeTargetOf(m.agent.prompt, m.command) : ''
    const pipe = pipeTarget ? parsePipeTarget(pipeTarget) : null
    const url = pipe ? pipe.url : monitorUrl(m)
    const ref = url && !pipe ? parsePrUrl(url) : null
    const named = ref ? prName(ref, url, index) : null
    const target = pipe ? targetLabel(pipe) : (named?.target ?? m.description)
    const fields = [target, m.description, m.event?.line ?? '', m.agent.repo, named?.pr?.title ?? '']
    if (ws.length && !matches(fields, ws)) continue
    const match = [...(url ? [matchUrl(url)] : []), ...(pipeTarget ? [matchTarget(pipeTarget)] : []), matchName(m.agent.title)]
    const own = waits.get(m.key) ?? []
    const group = own.length && m.state !== MonitorState.Ended ? 'needs' : GROUP[m.state]
    rows.push(
      {
        key: m.key,
        m,
        group,
        kind,
        url,
        forge: ref?.forge ?? pipe?.forge ?? '',
        target,
        pr: named?.pr ?? null,
        pipeTarget,
        match,
        hit: hitsIn(target, ws),
        waits: own,
        handed: handed.get(m.key) ?? [],
      },
    )
  }
  for (const [key, a] of alone) {
    const r = standInRow(key, a, index)
    if (ws.length && !matches([r.target, r.m.agent.repo, ...a.ps.map(p => p.title ?? '')], ws)) continue
    rows.push({ ...r, hit: hitsIn(r.target, ws) })
  }
  const rank = (r: RunRow): number => (r.waits.length && r.group !== RunGroup.Ended ? RANK.action : RANK[r.m.state])
  const order = (r: RunRow): number => RUN_GROUPS.indexOf(r.group) * 10 + rank(r)
  const latest = (r: RunRow): number => Math.max(r.m.event?.at ?? r.m.startedAt, ...[...r.waits, ...r.handed].map(p => p.at ?? 0))
  return rows.sort((a, b) => order(a) - order(b) || latest(b) - latest(a))
}

export const Role = { Mine: 'mine', Reviewer: 'reviewer' } as const
export type Role = (typeof Role)[keyof typeof Role]

const inRole = (pr: Pr, role: Role): boolean => (role === Role.Mine ? pr.mine : pr.review)

export function rolePrs(hosts: readonly HostResult[], role: Role, drafts: boolean): { pr: Pr; me: string }[] {
  return hosts
    .flatMap(h => h.prs.filter(pr => inRole(pr, role) && (drafts || !pr.draft)).map(pr => ({ pr, me: h.me })))
    .sort((a, b) => Number(a.pr.draft) - Number(b.pr.draft) || b.pr.createdAt - a.pr.createdAt)
}

export const roleCounts = (hosts: readonly HostResult[], drafts: boolean): Record<Role, number> => ({
  mine: rolePrs(hosts, Role.Mine, drafts).length,
  reviewer: rolePrs(hosts, Role.Reviewer, drafts).length,
})

import { useEffect, useRef, useState } from 'preact/hooks'
import { HOME, PageId } from '../../../backend/settings/pages.ts'
import { PopKind, popOfHash } from '../main/popaddress.ts'
import type { Dominus } from '../preload.ts'
import { backTo, sessionLeft } from './lastsession.ts'
import { CallOutcome, outcomeOf } from './outcome.ts'
import { type Toast, toasts } from './toasts.ts'
import type { Work } from './worknames.ts'
import type { AgentRole } from '../../../backend/agents/roles.ts'
import type { PrFamily } from '../../../backend/services/monitors/families.ts'

export const ContextLineKind = { Add: 'add', Del: 'del', None: '' } as const
export type ContextLineKind = (typeof ContextLineKind)[keyof typeof ContextLineKind]
export const StandIn = { Left: 'left', Gone: 'gone', Handed: 'handed' } as const
export type StandIn = (typeof StandIn)[keyof typeof StandIn]
export const RunGroup = { Needs: 'needs', Watching: 'watching', Ended: 'ended' } as const
export type RunGroup = (typeof RunGroup)[keyof typeof RunGroup]
export const ReviewAgentState = { Started: 'started', NoClone: 'no-clone', Failed: 'failed' } as const
export type ReviewAgentState = (typeof ReviewAgentState)[keyof typeof ReviewAgentState]
export const Until = { Merged: 'merged', Pipeline: 'pipeline', Hours8: '8h', Hours24: '24h' } as const
export type Until = (typeof Until)[keyof typeof Until]
export const Whose = { Mine: 'mine', Reviewer: 'reviewer' } as const
export type Whose = (typeof Whose)[keyof typeof Whose]

declare global {
  interface Window {
    dominus: Dominus
  }
}
export const D = (): Dominus => window.dominus

export const State = { Needs: 'needs', Working: 'working', Done: 'done', Idle: 'idle' } as const
export type State = (typeof State)[keyof typeof State]
export type MonitorEvent = { line: string; tag: string; at: number }
export const MonitorState = { Watching: 'watching', Action: 'action', Stale: 'stale', Ended: 'ended' } as const
export type MonitorState = (typeof MonitorState)[keyof typeof MonitorState]
export type MonitorRun = { task: string; startedAt: number; ended: { reason: string; at: number } | null; events: MonitorEvent[] }
export type Monitor = { key: string; task?: string; description: string; kind: string; command?: string; state: MonitorState; busy?: boolean; event?: MonitorEvent | null; startedAt: number; ended?: { reason: string; at: number } | null; history?: MonitorRun[] }
export const ForgeId = { Gh: 'gh', Gl: 'gl' } as const
export type ForgeId = (typeof ForgeId)[keyof typeof ForgeId]
export type AgentPr = { forge: ForgeId; host: string; repo: string; number: number; url: string; title: string; ref: string; state?: PrFamily['state'] }
export type PastMonitor = { description: string; kind: string; url: string; startedAt: number }
export const Need = { Question: 'question', Permission: 'permission', Input: 'input' } as const
export type Need = (typeof Need)[keyof typeof Need]
export type Agent = {
  id: string
  pid?: number
  kind: string
  title: string
  repo: string
  worktree?: string
  cwd: string
  branch?: string
  state: State
  need: Need | null
  via?: string
  cmd: string
  since: number
  stateSince: number
  prompt: string
  ctx?: number
  model?: string
  jobId: string | null
  pane: { pane: string; session: string; win: number; window: string } | null
  monitors: Monitor[]
  isWatcher: boolean
  isStopped: boolean
  failed?: boolean
  lane: State | null
  where: string
  toReview?: number
  last?: { who: 'you' | 'agent'; text: string }
  recap?: string
  prs?: AgentPr[]
  tickets?: string[]
  pastMonitors?: PastMonitor[]
  role?: AgentRole
}
export type ProposalSummary = {
  id: string
  kind: string
  status: string
  at: number
  title: string
  headline: { subject: string; action: string; detail: string; ref: string } | null
  preview?: string
  agentId: string | null
  isRunning: boolean
  isEditable: boolean
  isOnApprovals: boolean
  canAlways: boolean
  result: { isOk: boolean; message: string; at: number } | null
  work: Work
}
export type Note = { file: string; title: string; message: string; detail?: string; url?: string; session: string; at: number; agentId: string | null }
export type Brings = { what: string; file: string }
export type UntrustedRepo = { id: string; folder: string; brings: Brings[]; starts: { title: string; isAuto: boolean; at: number }[] }
export type Snapshot = {
  at: number
  agents: Agent[]
  families?: PrFamily[]
  counts: { needs: number; working: number; done: number; idle: number; watching: number; monitors: number; proposals: number; notes: number }
  proposals: ProposalSummary[]
  handed?: ProposalSummary[]
  scheduled?: ProposalSummary[]
  notes: Note[]
  untrusted?: UntrustedRepo[]
  stale: string
  revs?: Record<string, string>
}
export type Result = { isOk: boolean; message: string }
const PastKind = { Agent: 'agent', Monitor: 'monitor', Drafter: 'drafter' } as const
type PastKind = (typeof PastKind)[keyof typeof PastKind]
const How = { Finished: 'finished', Closed: 'closed', Failed: 'failed' } as const
type How = (typeof How)[keyof typeof How]
export type PastAgent = { id: string; jobId: string; title: string; repo: string; worktree: string; branch: string; ticket: string; cwd: string; prompt: string; startedAt: number; endedAt: number; how: How; kind: PastKind; role: AgentRole | null; hasFolder: boolean }
export type Reply<T = unknown> = { status: number; type: string; body: T }

type Live = { snapshot: Snapshot | null; isUp: boolean; isDown: boolean; result: (Result & { actionId: string }) | null; tick: number }
let live: Live = { snapshot: null, isUp: false, isDown: false, result: null, tick: 0 }
const listeners = new Set<() => void>()
const emit = (next: Partial<Live>) => {
  live = { ...live, ...next, tick: live.tick + 1 }
  for (const l of listeners) l()
}

export function startLive(): void {
  D().onEvent(e => {
    if (e.type === 'snapshot') {
      const snap = e.data as Snapshot
      const was = live.snapshot
      const { needs, working, done, idle, watching, monitors } = was?.counts ?? snap.counts
      const merged =
        snap.at === 0 && was
          ? { ...snap, agents: was.agents, proposals: was.proposals, handed: was.handed, scheduled: was.scheduled, revs: was.revs, counts: { ...snap.counts, needs, working, done, idle, watching, monitors, proposals: was.counts.proposals } }
          : snap
      emit({ snapshot: merged, isUp: true, isDown: false })
    }
    else if (e.type === 'actionResult') {
      const { actionId, result } = e.data as { actionId: string; result: Result }
      emit({ result: { ...result, actionId } })
    }
    else if (e.type === 'connection') {
      const { isUp } = e.data as { isUp: boolean }
      emit({ isUp, isDown: !isUp })
    }
  })
  void D()
    .call('GET', '/v1/snapshot')
    .then(r => {
      if (r.status === 200 && !live.snapshot) emit({ snapshot: r.body as Snapshot, isUp: true, isDown: false })
    })
}

export function useLive(): Live {
  const [tick, set] = useState(live.tick)
  useEffect(() => {
    const l = () => set(live.tick)
    listeners.add(l)
    if (live.tick !== tick) set(live.tick)
    return () => {
      listeners.delete(l)
    }
  }, [])
  return live
}

export const call = <T = unknown>(method: string, path: string, body?: unknown, key?: string): Promise<Reply<T>> => D().call(method, path, body, key) as Promise<Reply<T>>

export type IdempotencyKey = { key: string; heard: (status: number) => void }
export function useIdempotencyKey(): (body: unknown) => IdempotencyKey {
  const last = useRef<{ body: string; key: string } | null>(null)
  return body => {
    const text = JSON.stringify(body)
    if (last.current?.body !== text) last.current = { body: text, key: crypto.randomUUID() }
    const mine = last.current
    return {
      key: mine.key,
      heard: status => {
        if (status !== 0 && last.current === mine) last.current = null
      },
    }
  }
}

export function messageOf(r: Reply): Result {
  const b = r.body as Record<string, unknown> | null
  if (r.status >= 200 && r.status < 300) {
    if (b && typeof b === 'object' && 'isOk' in b) return { isOk: Boolean(b.isOk), message: String(b.message ?? '') }
    return { isOk: true, message: '' }
  }
  const title = b && typeof b === 'object' ? String((b.type === 'internal' && b.detail) || (b.title ?? b.detail ?? '')) : String(b ?? '')
  const field = b && typeof b === 'object' && Array.isArray(b.errors) ? b.errors.map((e: { message?: string }) => e.message).filter(m => m && m !== title).join(' · ') : ''
  return { isOk: false, message: [title, field].filter(Boolean).join(': ') || `dominusd answered ${r.status}` }
}

export const opened = (why: string): void => {
  if (why) say({ isOk: false, message: why })
}

const toastListeners = new Set<() => void>()
const toastLife = toasts(() => {
  for (const l of toastListeners) l()
})
export const say = toastLife.say
export const holdToast = toastLife.hold
export const closeToast = toastLife.close
export function useToast(): Toast | null {
  const [, set] = useState(0)
  useEffect(() => {
    const l = () => set(n => n + 1)
    toastListeners.add(l)
    return () => {
      toastListeners.delete(l)
    }
  }, [])
  return toastLife.current()
}

let acts = 0
const actWatchers = new Set<() => void>()
function useActs(): number {
  const [, bump] = useState(0)
  useEffect(() => {
    const f = () => bump(x => x + 1)
    actWatchers.add(f)
    return () => void actWatchers.delete(f)
  }, [])
  return acts
}

export async function act(method: string, path: string, body?: unknown, once?: IdempotencyKey): Promise<Result & { body: unknown }> {
  const sep = path.includes('?') ? '&' : '?'
  const waits = method !== 'GET' && !path.includes('wait=')
  const r = await call(method, waits ? `${path}${sep}wait=true` : path, body, once?.key)
  once?.heard(r.status)
  const res = messageOf(r)
  say(res)
  acts++
  for (const f of actWatchers) f()
  return { ...res, body: r.body }
}

export type Question = { text: string; yes: string; isDanger: boolean; skip?: string; answer: (yes: boolean, remember?: boolean) => void }
let question: Question | null = null
const questionListeners = new Set<() => void>()
export function ask(text: string, yes: string, isDanger = false, skip?: string): Promise<boolean> {
  question?.answer(false)
  return new Promise(resolve => {
    const q: Question = {
      text,
      yes,
      isDanger,
      skip,
      answer: (v, remember) => {
        if (question !== q) return
        question = null
        for (const l of questionListeners) l()
        if (v && remember && skip) void dontAsk(skip)
        resolve(v)
      },
    }
    question = q
    for (const l of questionListeners) l()
  })
}
async function dontAsk(key: string): Promise<void> {
  const r = messageOf(await call('PATCH', '/v1/settings', { [key]: false }))
  if (!r.isOk) say({ isOk: false, message: `Couldn’t save “Don’t ask again”: ${r.message}` })
}
export function useQuestion(): Question | null {
  const [, bump] = useState(0)
  useEffect(() => {
    const l = () => bump(n => n + 1)
    questionListeners.add(l)
    return () => {
      questionListeners.delete(l)
    }
  }, [])
  return question
}

export function stopMonitor(m: Pick<Monitor, 'key' | 'description'>, owner: string): Promise<Result | null> {
  return onlyOne(`stop:${m.key}`, async () => {
    const s = await call<SettingsRows>('GET', '/v1/settings')
    const askFirst = s.status !== 200 || s.body.sections.flatMap(x => x.rows).find(r => r.key === 'hub.askStopMonitor')?.value !== false
    if (askFirst && !(await ask(`Stop monitor ${m.description}? ${owner} and its other monitors keep running.`, 'Stop monitor', true, 'hub.askStopMonitor'))) return null
    return act('POST', `/v1/monitors/${enc(m.key)}/stop`)
  })
}

const underWay = new Set<string>()
export async function onlyOne<T>(key: string, f: () => Promise<T>): Promise<T | null> {
  if (underWay.has(key)) return null
  underWay.add(key)
  try {
    return await f()
  } finally {
    underWay.delete(key)
  }
}

export function useOnce(): [boolean, <T>(f: () => Promise<T>) => Promise<T | undefined>] {
  const [busy, setBusy] = useState(false)
  const running = useRef(false)
  const once = async <T,>(f: () => Promise<T>): Promise<T | undefined> => {
    if (running.current) return undefined
    running.current = true
    setBusy(true)
    try {
      return await f()
    } finally {
      running.current = false
      setBusy(false)
    }
  }
  return [busy, once]
}

function covers(key: string, path: string): boolean {
  const k = key.split('/')
  const p = path.split('/')
  return p.length >= k.length && k.every((seg, i) => (seg === '*' ? p[i] !== '' : seg === p[i]))
}

function revOf(path: string | null, revs: Record<string, string> | undefined): string {
  if (!path || !revs) return ''
  const bare = path.split('?')[0]
  return Object.entries(revs)
    .filter(([key]) => covers(key, bare))
    .map(([, v]) => v)
    .join(',')
}

export type Failure = { path: string; message: string }
const failures = new Map<symbol, Failure>()
const failureListeners = new Set<() => void>()
function setFailure(owner: symbol, f: Failure | null): void {
  const was = failures.get(owner)
  if (f ? was?.path === f.path && was.message === f.message : !was) return
  if (f) failures.set(owner, f)
  else failures.delete(owner)
  for (const l of failureListeners) l()
}
export function useFailures(): Failure[] {
  const [, set] = useState(0)
  useEffect(() => {
    const l = () => set(n => n + 1)
    failureListeners.add(l)
    return () => {
      failureListeners.delete(l)
    }
  }, [])
  return [...new Map([...failures.values()].map(f => [f.path, f])).values()]
}

const sharing = new Map<string, Promise<Reply>>()
function sharedGet<T>(path: string): Promise<Reply<T>> {
  const was = sharing.get(path)
  if (was) return was as Promise<Reply<T>>
  const p = call<T>('GET', path).catch((err: unknown): Reply<T> => ({ status: 0, type: '', body: { title: err instanceof Error ? err.message : String(err) } as T }))
  sharing.set(path, p)
  setTimeout(() => {
    if (sharing.get(path) === p) sharing.delete(path)
  }, 0)
  return p
}

type Read<T> = { data: T | null; error: string | null; notApplicable: string | null; isLoading: boolean }
export function useApi<T>(path: string | null, deps: unknown[] = []): Read<T> & { reload: () => void } {
  const owner = useRef(Symbol('useApi')).current
  const [state, setState] = useState<Read<T> & { path: string | null }>({ path: null, data: null, error: null, notApplicable: null, isLoading: true })
  const [n, setN] = useState(0)
  const { result, snapshot, isUp } = useLive()
  const rev = revOf(path, snapshot?.revs)
  const acted = useActs()
  useEffect(() => {
    if (!path) {
      setFailure(owner, null)
      return
    }
    let gone = false
    setState(s => ({ ...s, isLoading: true }))
    void sharedGet<T>(path).then(r => {
      if (gone) return
      const outcome = outcomeOf(r)
      if (outcome !== CallOutcome.Failed) {
        setState({ path, data: outcome === CallOutcome.Ok ? r.body : null, error: null, notApplicable: outcome === CallOutcome.Ok ? null : messageOf(r).message, isLoading: false })
        setFailure(owner, null)
        return
      }
      const message = r.status === 0 ? 'dominusd isn’t answering' : messageOf(r).message
      setState(s => ({ path, data: s.path === path ? s.data : null, error: message, notApplicable: null, isLoading: false }))
      setFailure(owner, { path: path.split('?')[0] ?? path, message })
    })
    return () => {
      gone = true
    }
  }, [path, n, result, acted, rev, isUp && state.error !== null, ...deps])
  useEffect(() => () => setFailure(owner, null), [])
  const isThis = state.path === path
  return { data: isThis ? state.data : null, error: isThis ? state.error : null, notApplicable: isThis ? state.notApplicable : null, isLoading: !isThis || state.isLoading, reload: () => setN(x => x + 1) }
}

type SettingsRows = { sections: { rows: { key?: string; value?: unknown }[] }[] }
export function useSetting(key: string): unknown {
  const { data } = useApi<SettingsRows>('/v1/settings')
  return data?.sections.flatMap(x => x.rows).find(r => r.key === key)?.value
}

export const Screen = { ...PageId, Settings: 'settings' } as const
export type Screen = (typeof Screen)[keyof typeof Screen]
export type Route = { screen: Screen; agentId?: string; tab?: string; id?: string; isReturn?: boolean; visit?: number }
export const Sidebar = { Open: 'open', Shut: 'shut' } as const
export type Sidebar = (typeof Sidebar)[keyof typeof Sidebar]
export const Dialog = { NewAgent: 'newAgent', Palette: 'palette', ReleaseNotes: 'releaseNotes' } as const
export type Dialog = (typeof Dialog)[keyof typeof Dialog]
type Nav = { route: Route; dialog: Dialog | null; newAgent: { folder?: string; prompt?: string } | null; sidebar: Sidebar; opened: number; lastAgent: string | null; lastSession?: string }
export const popped = popOfHash(globalThis.location?.hash ?? '')
let nav: Nav = { route: { screen: HOME }, dialog: null, newAgent: null, sidebar: Sidebar.Shut, opened: 0, lastAgent: null }
const navListeners = new Set<() => void>()
const setNav = (next: Partial<Nav>) => {
  nav = { ...nav, ...next }
  for (const l of navListeners) l()
}
type Leaving = (to: Route) => Promise<boolean>
let leaving: Leaving | null = null
export function guardLeaving(check: Leaving | null): void {
  leaving = check
  for (const l of navListeners) l()
}
function arrive(route: Route): void {
  const lastSession = sessionLeft(nav.route, nav.lastSession)
  setNav({ route: backTo(route, lastSession), dialog: null, lastSession })
}
const staysHere = (to: Route): boolean => !popped || (popped.kind === PopKind.Page ? to.screen === popped.page : to.screen === Screen.Session && to.agentId === popped.id)
export function go(route: Route): Promise<boolean> {
  if (!staysHere(route)) {
    D().win.showMain({ screen: route.screen, agentId: route.agentId, tab: route.tab, id: route.id })
    return Promise.resolve(true)
  }
  const check = leaving
  if (!check) {
    arrive(route)
    return Promise.resolve(true)
  }
  return check(route).then(yes => {
    if (yes) arrive(route)
    return yes
  })
}
export const guarded = (): boolean => leaving !== null
export const asking = (): boolean => question !== null || leaving !== null
export const pin = (part: Partial<Route>): void => setNav({ route: { ...nav.route, ...part } })
export const openDialog = (dialog: Nav['dialog'], newAgent: Nav['newAgent'] = null) => setNav({ dialog, newAgent, opened: nav.opened + (dialog ? 1 : 0) })
export const toggleSidebar = () => setNav({ sidebar: nav.sidebar === Sidebar.Open ? Sidebar.Shut : Sidebar.Open })
export const currentNav = (): Nav => nav

export function usePinned<T extends { id: string }>(items: readonly T[], key: 'id' | 'agentId'): T | null | undefined {
  const { route } = useNav()
  const named = route[key]
  const first = items[0]?.id
  useEffect(() => {
    if (!named && first) pin({ [key]: first })
  }, [named, first])
  if (!named) return items[0] ?? null
  return items.find(x => x.id === named)
}

export function useNav(): Nav {
  const [, set] = useState(0)
  useEffect(() => {
    const l = () => set(n => n + 1)
    navListeners.add(l)
    return () => {
      navListeners.delete(l)
    }
  }, [])
  return nav
}

export function openAgent(a: Agent, tab?: string): Promise<boolean> {
  return go({ screen: Screen.Session, agentId: a.id, tab }).then(opened => {
    if (!opened) return false
    if (a.state === State.Done) void call('POST', `/v1/agents/${encodeURIComponent(a.id)}/seen`)
    setNav({ lastAgent: a.id })
    return true
  })
}

export function openWhenListed(before: ReadonlySet<string>, started: unknown): void {
  const { name, jobId } = (started as { name?: string; jobId?: string } | null) ?? {}
  if (!name && !jobId) return
  const isIt = (a: Agent) => (jobId ? a.jobId === jobId : a.title === name)
  const from = currentNav().route
  const t0 = Date.now()
  const look = setInterval(async () => {
    const r = await call<{ agents: Agent[] }>('GET', '/v1/agents')
    const found = r.status === 200 ? r.body.agents.find(a => !before.has(a.id) && isIt(a)) : undefined
    if (found && currentNav().route === from && !asking()) openAgent(found)
    if (found || currentNav().route !== from || Date.now() - t0 > 20_000) clearInterval(look)
  }, 700)
}

export function ago(ms: number | undefined | null, now = Date.now()): string {
  if (!ms) return ''
  const s = Math.max(0, Math.round((now - ms) / 1000))
  if (s < 60) return `${s}s`
  const m = Math.round(s / 60)
  if (m < 60) return `${m}m`
  const h = Math.floor(m / 60)
  if (h < 24) return m % 60 ? `${h}h ${m % 60}m` : `${h}h`
  return `${Math.floor(h / 24)}d`
}

export const home = (p: string): string => p.replace(/^\/home\/[^/]+/, '~')
export const enc = encodeURIComponent

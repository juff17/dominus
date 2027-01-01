import { useSyncExternalStore } from 'preact/compat'
import { useEffect, useRef, useState } from 'preact/hooks'
import { HOME, PageId } from '../../../backend/settings/pages.ts'
import { PopKind, popOfHash } from '../main/popaddress.ts'
import { type ChangeMessage, covers } from '../../../backend/core/changes.ts'
import { type Stale, type Whole, followState } from '../../../backend/core/follow-state.ts'
import { agentAt } from './agentids.ts'
import { changes, useSync } from './effects.ts'
import type { Ask } from './memory.ts'
import { followOlder, isFromOlder } from '../older/state.ts'
import { type Left, backTo, sessionLeft } from './lastsession.ts'
import { isGuarded, mayLeave } from './leaving.ts'
import { onlyOne } from './onlyone.ts'
import { CallOutcome, outcomeOf } from './outcome.ts'
import { sends } from './sends.ts'
import { onceSeen } from './sight.ts'
import { type Toast, toasts } from './toasts.ts'
import { wholeState } from './wholestate.ts'
import { watchesWithSession } from '../../../backend/agents/coders/coder.ts'
import type { Snapshot } from '../../../backend/daemon/api.ts'
import type { Agent, Monitor } from '../../../backend/services/agents/api.ts'
import { D, type Got, type Reply, call, pages, send, split, urlOf, waiting } from './request.ts'

export type { Agent, AgentPr, Brings, Monitor, PastMonitor, UntrustedRepo } from '../../../backend/services/agents/api.ts'
export type { PastAgent } from '../../../backend/services/agents/history-api.ts'
export type { ProposalSummary } from '../../../backend/services/approvals/api.ts'
export type { PrFamily } from '../../../backend/services/monitors/api.ts'
export type { Note } from '../../../backend/services/workspace/api.ts'
export { D, type Reply, call } from './request.ts'

export const ContextLineKind = { Add: 'add', Del: 'del', None: '' } as const
export type ContextLineKind = (typeof ContextLineKind)[keyof typeof ContextLineKind]
export const RunGroup = { Needs: 'needs', Watching: 'watching', Ended: 'ended' } as const
export type RunGroup = (typeof RunGroup)[keyof typeof RunGroup]
export const ReviewAgentState = { Started: 'started', NoClone: 'no-clone', Failed: 'failed' } as const
export type ReviewAgentState = (typeof ReviewAgentState)[keyof typeof ReviewAgentState]
export const Until = { Merged: 'merged', Pipeline: 'pipeline', Hours8: '8h', Hours24: '24h' } as const
export type Until = (typeof Until)[keyof typeof Until]
export const Whose = { Mine: 'mine', Reviewer: 'reviewer' } as const
export type Whose = (typeof Whose)[keyof typeof Whose]

export const State = { Needs: 'needs', Working: 'working', Done: 'done', Idle: 'idle' } as const
export type State = (typeof State)[keyof typeof State]
export const MonitorState = { Watching: 'watching', Action: 'action', Stale: 'stale', Ended: 'ended' } as const
export type MonitorState = (typeof MonitorState)[keyof typeof MonitorState]
export const ForgeId = { Gh: 'gh', Gl: 'gl' } as const
export type ForgeId = (typeof ForgeId)[keyof typeof ForgeId]
export const Need = { Question: 'question', Permission: 'permission', Input: 'input' } as const
export type Need = (typeof Need)[keyof typeof Need]
export type MonitorRun = NonNullable<Monitor['history']>[number]
export type MonitorEvent = MonitorRun['events'][number]
export type Result = { isOk: boolean; message: string }
type Live = { snapshot: Snapshot | null; isUp: boolean; isDown: boolean; tick: number }
let live: Live = { snapshot: null, isUp: false, isDown: false, tick: 0 }
const liveChanges = changes()
const redraws = changes()
const moments = changes()
const countOn = (): void => onceSeen(moments.tell)
const emit = (next: Partial<Live>) => {
  const { isUp, isDown } = live
  live = { ...live, ...next, tick: live.tick + 1 }
  liveChanges.tell()
  if (live.isUp === isUp && live.isDown === isDown) onceSeen(redraws.tell)
  else redraws.tell()
  countOn()
}

const sent = sends()
let told: Snapshot | null = null
const marked = (): Snapshot | null => told && sent.mark(told)

function shownFrom(snap: Snapshot): Snapshot {
  const was = told
  if (snap.at !== 0 || !was) return snap
  const { needs, working, done, idle, watching, monitors, proposals } = was.counts
  return { ...snap, agents: was.agents, proposals: was.proposals, handed: was.handed, scheduled: was.scheduled, counts: { ...snap.counts, needs, working, done, idle, watching, monitors, proposals } }
}
const show = (snap: Snapshot): void => {
  told = shownFrom(snap)
  emit({ snapshot: marked(), isUp: true, isDown: false })
}

export function beginSend(id: string): boolean {
  if (!sent.begin(id)) return false
  emit({ snapshot: marked() })
  return true
}
export function endSend(id: string, isDone: boolean): void {
  sent.end(id, isDone)
  emit({ snapshot: marked() })
}
export const isStillFree = (p: { id: string }): boolean => live.snapshot?.proposals.some(x => x.id === p.id && !x.isRunning) ?? false

const WHOLE_AGAIN_MS = 1000
const askWhole = (): Promise<Whole<Snapshot> | null> =>
  wholeState<Whole<Snapshot>>({ ask: () => send('GET /v1/snapshot'), againMs: WHOLE_AGAIN_MS, gaveUp: status => D().state.unread(status) })

let isOlderShown = false
const following = followState<Snapshot>({
  askWhole: async () => {
    const whole = await askWhole()
    if (whole && isFromOlder(whole) && !live.snapshot) older.snapshot(whole)
    return whole
  },
  onState: (snap, stale) => {
    if (isOlderShown || stale === 'all') pages.clear()
    readAgain(isOlderShown ? 'all' : stale)
    isOlderShown = false
    if (snap !== told || !live.isUp) show(snap)
  },
  onMismatch: ({ seq, parts }) => D().state.differed(seq, parts),
})
const older = followOlder<Snapshot>({
  show: snap => {
    isOlderShown = true
    show(snap)
  },
  readAgain: again,
})
const isNumbered = (): boolean => following.held() !== null && !isOlderShown

export function startLive(): void {
  D().onEvent(e => {
    if (e.type === 'snapshot') {
      const snap = e.data as Whole<Snapshot>
      if (isFromOlder(snap)) older.snapshot(snap)
      else following.whole(snap)
    } else if (e.type === 'changes') following.changes(e.data as ChangeMessage)
    else if (e.type === 'check') void following.check()
    else if (e.type === 'actionResult' && !isNumbered()) readAgain('all')
    else if (e.type === 'connection') {
      const { isUp } = e.data as { isUp: boolean }
      if (!isUp) pages.clear()
      emit({ isUp, isDown: !isUp })
    }
  })
  void following.ask()
}

export function useLive(): Live {
  redraws.useChanges()
  return live
}
export const useLiveNow = <T>(pick: (now: Live) => T): T => useSyncExternalStore(liveChanges.listen, () => pick(live))
export const followAgents = (heard: (agents: readonly Agent[]) => void): (() => void) =>
  liveChanges.listen(() => {
    if (live.snapshot) heard(live.snapshot.agents)
  })
export const agentNow = (id: string): Agent | undefined => agentAt(live.snapshot?.agents ?? [], id)
const useIsUp = (): boolean => useLiveNow(now => now.isUp)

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

const toastChanges = changes()
const toastLife = toasts(() => {
  toastChanges.tell()
})
export const say = toastLife.say
export const holdToast = toastLife.hold
export const closeToast = toastLife.close
export const forgetToast = toastLife.forget
export function useToast(): Toast | null {
  toastChanges.useChanges()
  return toastLife.current()
}

export type Acted<T = unknown> = { isOk: true; message: string; body: T } | { isOk: false; message: string; body: unknown }
export async function act<T>(method: string, path: string, body?: unknown, once?: IdempotencyKey, tell: (r: Result, reply: Reply) => void = say): Promise<Acted<T>> {
  const r = await call<T>(method, waiting(path), body, once?.key)
  once?.heard(r.status)
  const { isOk, message } = messageOf(r)
  tell({ isOk, message }, r)
  if (!isNumbered() || !live.isUp) readAgain('all')
  return isOk ? { isOk, message, body: r.body } : { isOk, message, body: r.body }
}

export type Question = { text: string; yes: string; isDanger: boolean; skip?: string; answer: (yes: boolean, remember?: boolean) => void }
let question: Question | null = null
const questionChanges = changes()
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
        questionChanges.tell()
        if (v && remember && skip) void dontAsk(skip)
        resolve(v)
      },
    }
    question = q
    questionChanges.tell()
  })
}
async function dontAsk(key: string): Promise<void> {
  const r = messageOf(await saveSettings({ [key]: false }))
  if (!r.isOk) say({ isOk: false, message: `Couldn’t save “Don’t ask again”: ${r.message}` })
}
export function useQuestion(): Question | null {
  questionChanges.useChanges()
  return question
}

export function stopMonitor(m: Pick<Monitor, 'key' | 'description'>, owner: string): Promise<Result | null> {
  return onlyOne(`stop:${m.key}`, async () => {
    const s = await send('GET /v1/settings')
    const askFirst = s.status !== 200 || s.body.sections.flatMap(x => x.rows).find(r => r.key === 'hub.askStopMonitor')?.value !== false
    if (askFirst && !(await ask(`Stop monitor ${m.description}? ${watchesWithSession(m.key) ? `This also closes its session, ${owner}.` : `${owner} and its other monitors keep running.`}`, 'Stop monitor', true, 'hub.askStopMonitor'))) return null
    return act(...split('POST /v1/monitors/{monitorKey}/stop', { monitorKey: m.key }))
  })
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

type OnScreen = { path: string; again: () => void; hear: (body: unknown) => void }
const onScreen = new Set<OnScreen>()
function again(isStale: (path: string) => boolean): void {
  pages.changed(isStale)
  for (const r of [...onScreen]) if (isStale(r.path)) onceSeen(r.again)
}
const readAgain = (stale: Stale): void => again(path => stale === 'all' || stale.some(read => covers(read, path)))
export function useReadAgain(path: string | null, read: () => void, hear: OnScreen['hear'] = () => {}): void {
  useSync(() => {
    if (!path) return null
    const again = () => {
      if (onScreen.has(mine)) read()
    }
    const mine: OnScreen = { path, again, hear }
    onScreen.add(mine)
    return () => void onScreen.delete(mine)
  }, [path])
}

export type Failure = { path: string; message: string }
const failures = new Map<symbol, Failure>()
const failureChanges = changes()
function setFailure(owner: symbol, f: Failure | null): void {
  const was = failures.get(owner)
  if (f ? was?.path === f.path && was.message === f.message : !was) return
  if (f) failures.set(owner, f)
  else failures.delete(owner)
  failureChanges.tell()
}
export function useFailures(): Failure[] {
  failureChanges.useChanges()
  return [...new Map([...failures.values()].map(f => [f.path, f])).values()]
}

export const First = { Reply: 'reply', Last: 'last', Current: 'current', Once: 'once' } as const
export type First = (typeof First)[keyof typeof First]
const isToldOfChanges = (): boolean => live.isUp && isNumbered()
const currentOf = (path: string): unknown => (isToldOfChanges() ? pages.current(path) : null)

type Flight = { reply: Promise<Reply>; ask: Ask; isNew: boolean; isKept: boolean }
const flights = new Map<string, Flight>()
const isStillRight = ({ ask, isNew }: Flight, first: First): boolean => ask.isCurrent && !ask.isDropped && (isNew || (first === First.Once && isToldOfChanges() && pages.isSettled()))
async function fly(path: string, isKept: () => boolean, ask: Ask): Promise<Reply> {
  const r = await call('GET', path).catch((err: unknown): Reply => ({ status: 0, type: '', body: { title: err instanceof Error ? err.message : String(err) } }))
  if (outcomeOf(r) !== CallOutcome.Ok) pages.failed(ask)
  else if (isKept()) return { ...r, body: pages.heard(ask, r.body) }
  else pages.leave(ask)
  return r
}
function sharedGet<T>(path: string, first: First): Promise<Reply<T>> {
  const was = flights.get(path)
  const isKept = first !== First.Reply
  if (was && isStillRight(was, first)) {
    was.isKept ||= isKept
    return was.reply as Promise<Reply<T>>
  }
  const ask = pages.ask(path)
  const mine: Flight = { ask, isNew: true, isKept, reply: fly(path, () => mine.isKept, ask) }
  flights.set(path, mine)
  setTimeout(() => {
    mine.isNew = false
  }, 0)
  void mine.reply.then(() => {
    if (flights.get(path) === mine) flights.delete(path)
    countOn()
  })
  return mine.reply as Promise<Reply<T>>
}

export async function saveSettings(values: Readonly<Record<string, unknown>>): Promise<Reply<Got<'GET /v1/settings'>>> {
  const r = await send('PATCH /v1/settings', {}, values)
  if (outcomeOf(r) !== CallOutcome.Ok) return r
  const path = urlOf('GET /v1/settings')
  flights.delete(path)
  const body = pages.heard(pages.ask(path), r.body)
  for (const x of [...onScreen]) if (x.path === path) x.hear(body)
  return r
}

export const readAhead = <T>(path: string): Promise<Reply<T>> => sharedGet<T>(path, First.Current)

type Read<T> = { data: T | null; error: string | null; notApplicable: string | null; isLoading: boolean }
type Seen<T> = Read<T> & { path: string | null }
function firstSeen<T>(path: string | null, first: First): Seen<T> {
  const body = !path || first === First.Reply ? null : first === First.Last ? pages.last(path) : currentOf(path)
  return { path, data: body as T | null, error: null, notApplicable: null, isLoading: body === null }
}

type Api<T> = Read<T> & { heardAt: number; reload: () => void; confirmed: () => Promise<T | null> }
export function useApi<T>(path: string | null, deps: unknown[] = [], first: First = First.Reply): Api<T> {
  const owner = useRef(Symbol('useApi')).current
  const [state, setState] = useState(() => firstSeen<T>(path, first))
  const [n, setN] = useState(0)
  const latest = useRef(0)
  const heard = useRef<{ path: string; data: T | null; at: number } | null>(null)
  const isAsking = useRef(false)
  const waiting = useRef<((data: T | null) => void)[]>([])
  const isUp = useIsUp()
  const at = state.path === path ? state : firstSeen<T>(path, first)
  if (at !== state) setState(at)
  const settle = (data: T | null) => {
    for (const done of waiting.current) done(data)
    waiting.current = []
  }
  const show = (data: T | null, notApplicable: string | null) => {
    if (!path) return
    heard.current = { path, data, at: Date.now() }
    setState(s => (s.path === path && s.data === data && data !== null && !s.error && !s.isLoading ? s : { path, data, error: null, notApplicable, isLoading: false }))
    setFailure(owner, null)
    settle(data)
  }
  const read = () => {
    if (!path) return
    const mine = ++latest.current
    isAsking.current = true
    setState(s => (s.isLoading || (first !== First.Reply && s.data !== null && !s.error) ? s : { ...s, isLoading: true }))
    void sharedGet<T>(path, first).then(r => {
      if (mine !== latest.current) return
      isAsking.current = false
      const outcome = outcomeOf(r)
      if (outcome !== CallOutcome.Failed) return outcome === CallOutcome.Ok ? show(r.body, null) : show(null, messageOf(r).message)
      const message = r.status === 0 ? 'dominusd isn’t answering' : messageOf(r).message
      const isHeard = heard.current?.path === path
      setState(s => ({ path, data: isHeard && s.path === path ? s.data : null, error: message, notApplicable: null, isLoading: false }))
      setFailure(owner, { path: path.split('?')[0] ?? path, message })
      settle(null)
    })
  }
  const hear = (body: unknown) => {
    if (isAsking.current) read()
    show(body as T, null)
  }
  useReadAgain(path, read, hear)
  useEffect(() => {
    if (!path) setFailure(owner, null)
    else if (first !== First.Once || n > 0 || at.data === null || currentOf(path) !== at.data) read()
    return () => {
      latest.current++
    }
  }, [path, n, isUp && at.error !== null, ...deps])
  useEffect(
    () => () => {
      setFailure(owner, null)
      settle(null)
    },
    [],
  )
  const confirmed = (): Promise<T | null> => (heard.current?.path === path ? Promise.resolve(heard.current.data) : new Promise(done => void waiting.current.push(done)))
  return { data: at.data, error: at.error, notApplicable: at.notApplicable, isLoading: at.isLoading, heardAt: heard.current?.path === path ? heard.current.at : 0, reload: () => setN(x => x + 1), confirmed }
}

export function useSetting(key: string): unknown {
  const { data } = useApi<Got<'GET /v1/settings'>>(urlOf('GET /v1/settings'), [], First.Once)
  return data?.sections.flatMap(x => x.rows).find(r => r.key === key)?.value
}

export const Screen = { ...PageId, Settings: 'settings' } as const
export type Screen = (typeof Screen)[keyof typeof Screen]
export type Route = { screen: Screen; agentId?: string; tab?: string; id?: string; isPast?: boolean; isReturn?: boolean; visit?: number }
export const Dialog = { NewAgent: 'newAgent', Palette: 'palette', ReleaseNotes: 'releaseNotes' } as const
export type Dialog = (typeof Dialog)[keyof typeof Dialog]
type Nav = { route: Route; dialog: Dialog | null; newAgent: { folder?: string; prompt?: string } | null; opened: number; visits: number; lastAgent: string | null; lastSession?: Left }
export const popped = popOfHash(globalThis.location?.hash ?? '')
let nav: Nav = { route: { screen: HOME }, dialog: null, newAgent: null, opened: 0, visits: 0, lastAgent: null }
const navChanges = changes()
const setNav = (next: Partial<Nav>) => {
  nav = { ...nav, ...next }
  navChanges.tell()
}
function arrive(route: Route): void {
  const lastSession = sessionLeft(nav.route, nav.lastSession)
  setNav({ route: backTo(route, lastSession), dialog: null, lastSession, visits: nav.visits + 1 })
}
const staysHere = (to: Route): boolean => !popped || (popped.kind === PopKind.Page ? to.screen === popped.page : to.screen === Screen.Session && to.agentId === popped.id)
export function go(route: Route): Promise<boolean> {
  if (!staysHere(route)) {
    D().win.showMain({ screen: route.screen, agentId: route.agentId, tab: route.tab, id: route.id, isPast: route.isPast })
    return Promise.resolve(true)
  }
  if (!isGuarded()) {
    arrive(route)
    return Promise.resolve(true)
  }
  return mayLeave().then(yes => {
    if (yes) arrive(route)
    return yes
  })
}
export const asking = (): boolean => question !== null || isGuarded() || nav.dialog !== null
export const pin = (part: Partial<Route>): void => setNav({ route: { ...nav.route, ...part } })
export const openDialog = (dialog: Nav['dialog'], newAgent: Nav['newAgent'] = null) => setNav({ dialog, newAgent, opened: nav.opened + (dialog ? 1 : 0) })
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
  navChanges.useChanges()
  return nav
}

export function openAgent(a: Agent, tab?: string): Promise<boolean> {
  return go({ screen: Screen.Session, agentId: a.id, tab }).then(opened => {
    if (!opened) return false
    if (a.state === State.Done) void send('PUT /v1/agents/{agentId}/marks', { agentId: a.id }, { isSeen: true })
    setNav({ lastAgent: a.id })
    return true
  })
}

const LISTED_WITHIN_MS = 20_000
export function openWhenListed(before: ReadonlySet<string>, { name, jobId }: { name?: string; jobId?: string }): void {
  if (!name && !jobId) return
  const from = currentNav().route
  whenListed(a => !before.has(a.id) && (jobId ? a.jobId === jobId : a.title === name), () => currentNav().route === from, a => {
    if (!asking()) void openAgent(a)
  })
}

export function whenListed(isIt: (a: Agent) => boolean, isStillWanted: () => boolean, found: (a: Agent) => void): void {
  const look = () => {
    const a = live.snapshot?.agents.find(isIt)
    if (!isStillWanted()) return stop()
    if (!a) return
    stop()
    found(a)
  }
  const unlisten = liveChanges.listen(look)
  const timer = setTimeout(() => stop(), LISTED_WITHIN_MS)
  const stop = () => {
    clearTimeout(timer)
    unlisten()
  }
  look()
}

export type AgoOf = (ms: number | undefined | null, now?: number) => string
const ago: AgoOf = (ms, now = Date.now()) => {
  if (!ms) return ''
  const s = Math.max(0, Math.round((now - ms) / 1000))
  if (s < 60) return `${s}s`
  const m = Math.round(s / 60)
  if (m < 60) return `${m}m`
  const h = Math.floor(m / 60)
  if (h < 24) return m % 60 ? `${h}h ${m % 60}m` : `${h}h`
  return `${Math.floor(h / 24)}d`
}
export const useAges = (say: (ago: AgoOf) => string): string => useSyncExternalStore(moments.listen, () => say(ago))

export const home = (p: string): string => p.replace(/^\/home\/[^/]+/, '~')

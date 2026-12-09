// The window's side of dominusd: the shapes docs/api/openapi.yaml gives,
// the snapshot every screen draws from (kept current by the event stream),
// calls, and where the app is.

import { useEffect, useRef, useState } from 'preact/hooks'
import type { Dominus } from '../preload.ts'
import { type Toast, toasts } from './toasts.ts'

declare global {
  interface Window {
    dominus: Dominus
  }
}
export const D = (): Dominus => window.dominus

export type State = 'needs' | 'working' | 'done' | 'idle'
export type MonitorEvent = { line: string; tag: string; at: number }
export type Monitor = { key: string; task?: string; description: string; kind: string; command?: string; state: 'watching' | 'action' | 'stale' | 'ended'; busy?: boolean; event?: MonitorEvent | null; startedAt: number; ended?: { reason: string; at: number } | null }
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
  need: 'question' | 'permission' | 'input' | 'monitor' | null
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
  // The board lane dominusd puts it in (agents/board.ts laneOf), null for a
  // watcher needing nothing.
  lane: State | null
  // Where it runs, as dominusd words it.
  where: string
  // In Done with this many changed files not yet marked Viewed.
  toReview?: number
}
export type ProposalSummary = {
  id: string
  kind: string
  status: string
  at: number
  title: string
  // The title in parts; null on a proposal from before them.
  headline: { subject: string; action: string; detail: string; ref: string } | null
  agentId: string | null
  isRunning: boolean
  isEditable: boolean
  canAlways: boolean
  result: { isOk: boolean; message: string; at: number } | null
}
// `agentId`: the session it's from, as the tray finds it; null once that's gone.
export type Note = { file: string; title: string; message: string; session: string; at: number; agentId: string | null }
export type Snapshot = {
  at: number
  agents: Agent[]
  counts: { needs: number; working: number; done: number; idle: number; watching: number; monitors: number; proposals: number; notes: number }
  proposals: ProposalSummary[]
  // Approved and handed back to their sessions, which do them now.
  handed?: ProposalSummary[]
  notes: Note[]
  stale: string
  // Each resource's version, by its path (services/snapshot.ts): useApi
  // fetches again when the one it reads changes.
  revs?: Record<string, string>
}
export type Result = { isOk: boolean; message: string }
export type Reply<T = unknown> = { status: number; type: string; body: T }

// The latest snapshot, whether the stream is up, and the last action result
// (any client's: an actionResult event carries its id and its result).
// `isDown` is set once a try to connect has failed, so the window can tell
// "not up yet" (starting) from "can't reach it".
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
      // One from before a restarted dominusd's first look has no agents yet,
      // not none: the last agents stay until it looks, and with them what's
      // read against them (each proposal's agent, so a live hand-back isn't
      // offered Dismiss; the revs, so screens don't read agent-less lists).
      // Its stale text and notes are its own, so a watch that never looks
      // shows its "behind" banner rather than old agents passing for live.
      const was = live.snapshot
      const { needs, working, done, idle, watching, monitors } = was?.counts ?? snap.counts
      const merged =
        snap.at === 0 && was
          ? { ...snap, agents: was.agents, proposals: was.proposals, handed: was.handed, revs: was.revs, counts: { ...snap.counts, needs, working, done, idle, watching, monitors, proposals: was.counts.proposals } }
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
  // The stream's first snapshot can come before the window listens.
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
    // Catch an emit (e.g. startLive's GET /v1/snapshot) that landed between render and effect.
    if (live.tick !== tick) set(live.tick)
    return () => {
      listeners.delete(l)
    }
  }, [])
  return live
}

export const call = <T = unknown>(method: string, path: string, body?: unknown, key?: string): Promise<Reply<T>> => D().call(method, path, body, key) as Promise<Reply<T>>

// An Idempotency-Key for a start a screen sends: pressed again after a call
// that got no answer (it timed out, but dominusd may have started it), the
// same body goes with the same key and gets the first start's answer rather
// than a second agent. Once dominusd has answered, whatever it said, the
// next press is a new start with a new key: a failure fixed meanwhile, or the
// same PR watched again later, must run again.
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
        // Status 0: the main process got no answer.
        if (status !== 0 && last.current === mine) last.current = null
      },
    }
  }
}

// A problem's title, or a result's message, as one line for the toast.
export function messageOf(r: Reply): Result {
  const b = r.body as Record<string, unknown> | null
  if (r.status >= 200 && r.status < 300) {
    if (b && typeof b === 'object' && 'isOk' in b) return { isOk: Boolean(b.isOk), message: String(b.message ?? '') }
    return { isOk: true, message: '' }
  }
  const title = b && typeof b === 'object' ? String(b.title ?? b.detail ?? '') : String(b ?? '')
  // Field errors that only repeat the title (one bad field) are said once.
  const field = b && typeof b === 'object' && Array.isArray(b.errors) ? b.errors.map((e: { message?: string }) => e.message).filter(m => m && m !== title).join(' · ') : ''
  return { isOk: false, message: [title, field].filter(Boolean).join(': ') || `dominusd answered ${r.status}` }
}

// What opening a folder, the editor or a link said: why it didn't, or ''.
export const opened = (why: string): void => {
  if (why) say({ isOk: false, message: why })
}

// Toasts: what an action did, for a few seconds.
const toastListeners = new Set<() => void>()
const toastLife = toasts(() => {
  for (const l of toastListeners) l()
})
export const say = toastLife.say
export const holdToast = toastLife.hold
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

// An action: call, wait for its result, and say how it went.
// Every action done through act(): screens fetch their data again after
// one, as not every action sends an event that would say it changed.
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

// `body` is dominusd's answer as it came, for what it says besides how it
// went (the name a start gave its agent).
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

// A yes-or-no question in the window, in place of confirm(): Electron draws
// confirm() as a native box, out of the theme, and with no display at all
// (headless) it crashes. A new question answers the open one no. `skip` is
// the setting that turns the question off: the dialog then offers "Don't
// ask again", and a yes with it ticked turns that setting off.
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
// Settings can turn it back on; only a failure is worth a word.
async function dontAsk(key: string): Promise<void> {
  const r = messageOf(await call('PATCH', '/v1/settings', { [key]: false }))
  if (!r.isOk) say({ isOk: false, message: `Couldn't save “don't ask again”: ${r.message}` })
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

// Stops a monitor once the user says yes (unless hub.askStopMonitor is off).
// dominusd doesn't ask again: it takes the call as the answer.
export function stopMonitor(m: Pick<Monitor, 'key' | 'description'>, owner: string): Promise<Result | null> {
  return onlyOne(`stop:${m.key}`, async () => {
    const s = await call<SettingsRows>('GET', '/v1/settings')
    const askFirst = s.status !== 200 || s.body.sections.flatMap(x => x.rows).find(r => r.key === 'hub.askStopMonitor')?.value !== false
    if (askFirst && !(await ask(`Stop monitor ${m.description}? ${owner} and its other monitors keep running.`, 'Stop monitor', true, 'hub.askStopMonitor'))) return null
    return act('POST', `/v1/monitors/${enc(m.key)}/stop`)
  })
}

// One request at a time for one thing, whichever screen's button asks (the
// Board's and a session's Stop for one monitor): a second click while the
// first is under way sends nothing, so its answer (no such process, the todo
// gone) can't replace the first's.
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

// One action at a time from a button: busy from the click until dominusd
// answers, and a second click meanwhile sends nothing. A ref, as two clicks
// in one frame see the same render.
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

// Whether snapshot rev key `key` covers `path`: the same path or one under
// it, a * standing for any one segment.
function covers(key: string, path: string): boolean {
  const k = key.split('/')
  const p = path.split('/')
  return p.length >= k.length && k.every((seg, i) => (seg === '*' ? p[i] !== '' : seg === p[i]))
}

// The version of what `path` reads, as the snapshot last gave it: it
// changes whenever dominusd sees that resource change, whoever changed it.
export function revOf(path: string | null, revs: Record<string, string> | undefined): string {
  if (!path || !revs) return ''
  const bare = path.split('?')[0]
  return Object.entries(revs)
    .filter(([key]) => covers(key, bare))
    .map(([, v]) => v)
    .join(',')
}

// What the open screens couldn't read, one entry per useApi that failed, so
// the window says so in one place (main.tsx) rather than each screen reading
// as empty or still loading.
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
  // The same path read by two screens is said once.
  return [...new Map([...failures.values()].map(f => [f.path, f])).values()]
}

// Data a screen fetches, fetched again when dominusd says it changed (the
// snapshot's revs), after any action, and when asked. A read that fails
// keeps what was read before and is listed in useFailures until one works.
export function useApi<T>(path: string | null, deps: unknown[] = []): { data: T | null; error: string | null; reload: () => void; isLoading: boolean } {
  const owner = useRef(Symbol('useApi')).current
  // What was read is kept with the path it came from. Read again for the
  // same path, the old data stays up until the new arrives; for another path
  // (another agent) it is not that path's data, so there is none meanwhile.
  const [state, setState] = useState<{ path: string | null; data: T | null; error: string | null; isLoading: boolean }>({ path: null, data: null, error: null, isLoading: true })
  const [n, setN] = useState(0)
  // A read that failed is read again once the stream is back, even if no
  // rev moved (the same dominusd came back); one that worked waits for its
  // rev, not for a dominusd that hasn't looked yet.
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
    void call<T>('GET', path).then(r => {
      if (gone) return
      if (r.status === 200) {
        setState({ path, data: r.body, error: null, isLoading: false })
        setFailure(owner, null)
        return
      }
      // Status 0: the main process couldn't reach dominusd at all.
      const message = r.status === 0 ? 'dominusd isn’t answering' : messageOf(r).message
      setState(s => ({ path, data: s.path === path ? s.data : null, error: message, isLoading: false }))
      setFailure(owner, { path: path.split('?')[0] ?? path, message })
    })
    return () => {
      gone = true
    }
  }, [path, n, result, acted, rev, isUp && state.error !== null, ...deps])
  useEffect(() => () => setFailure(owner, null), [])
  const isThis = state.path === path
  return { data: isThis ? state.data : null, error: isThis ? state.error : null, isLoading: !isThis || state.isLoading, reload: () => setN(x => x + 1) }
}

// One setting's value, as dominusd reads it (a missing or broken one is its
// default); undefined until the settings have been read.
type SettingsRows = { sections: { rows: { key?: string; value?: unknown }[] }[] }
export function useSetting(key: string): unknown {
  const { data } = useApi<SettingsRows>('/v1/settings')
  return data?.sections.flatMap(x => x.rows).find(r => r.key === key)?.value
}

// Where the app is. Screens are routes; New agent and the palette open over them.
export type Screen = 'board' | 'session' | 'monitors' | 'approvals' | 'tickets' | 'todo' | 'diagrams' | 'settings'
export type Route = { screen: Screen; agentId?: string; tab?: string; id?: string }
// `opened` counts dialogs opened, so work that outlives one (a start that
// takes a while) can tell it's still the one open. `lastAgent` is the agent
// opened last, which screens with no agent of their own (Todo) take as
// "this repo".
type Nav = { route: Route; dialog: null | 'newAgent' | 'palette'; newAgent: { folder?: string; prompt?: string } | null; sidebar: 'open' | 'shut'; opened: number; lastAgent: string | null }
let nav: Nav = { route: { screen: 'board' }, dialog: null, newAgent: null, sidebar: 'open', opened: 0, lastAgent: null }
const navListeners = new Set<() => void>()
const setNav = (next: Partial<Nav>) => {
  nav = { ...nav, ...next }
  for (const l of navListeners) l()
}
// A screen holding something that leaving it would end (Session's shell)
// asks first: every go() waits on its answer. Set while that holds.
type Leaving = (to: Route) => Promise<boolean>
let leaving: Leaving | null = null
export function guardLeaving(check: Leaving | null): void {
  leaving = check
  // Session holds an ended agent's view only while this is set: it draws
  // again when it goes.
  for (const l of navListeners) l()
}
// Whether it went: false when the screen's question was answered No.
export function go(route: Route): Promise<boolean> {
  // The sidebar stays as the user left it: only its toggle opens or folds it.
  const check = leaving
  if (!check) {
    setNav({ route, dialog: null })
    return Promise.resolve(true)
  }
  return check(route).then(yes => {
    if (yes) setNav({ route, dialog: null })
    return yes
  })
}
// Whether a screen holds something leaving would end (Session's shell).
export const guarded = (): boolean => leaving !== null
// A question on screen, or one go() would ask: work that goes somewhere by
// itself, later, leaves it be rather than answer it No.
export const asking = (): boolean => question !== null || leaving !== null
// Writes into the route what a screen shows, leaving any dialog open: a
// list that fills in under New agent mustn't close it.
export const pin = (part: Partial<Route>): void => setNav({ route: { ...nav.route, ...part } })
export const openDialog = (dialog: Nav['dialog'], newAgent: Nav['newAgent'] = null) => setNav({ dialog, newAgent, opened: nav.opened + (dialog ? 1 : 0) })
export const toggleSidebar = () => setNav({ sidebar: nav.sidebar === 'open' ? 'shut' : 'open' })
// Where the app is now, for work that outlives the render that started it.
export const currentNav = (): Nav => nav

// The item a list screen shows: the one its route names, else the first,
// written into the route at once. So a list that changes under you (a new
// proposal sorting first, a watcher coming into Needs you) never swaps what
// you're reading, and acting on, for another. undefined when the one the
// route names has gone (settled, ended) since: the screen says so, rather
// than show the next one under your cursor.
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

// Opening an agent: a finished one's reply counts as read once it's open.
// Whether it opened.
export function openAgent(a: Agent, tab?: string): Promise<boolean> {
  // Read only once it's opened: No to "Close the shell?" leaves it as it was.
  return go({ screen: 'session', agentId: a.id, tab }).then(opened => {
    if (!opened) return false
    if (a.state === 'done') void call('POST', `/v1/agents/${encodeURIComponent(a.id)}/seen`)
    setNav({ lastAgent: a.id })
    return true
  })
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

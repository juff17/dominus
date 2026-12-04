// The window's side of dominusd: the shapes docs/api/openapi.yaml gives,
// the snapshot every screen draws from (kept current by the event stream),
// calls, and where the app is.

import { useEffect, useRef, useState } from 'preact/hooks'
import type { Dominus } from '../preload.ts'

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
  // Where it runs, as the TUI's card says it.
  where: string
}
export type ProposalSummary = {
  id: string
  kind: string
  status: string
  at: number
  title: string
  agentId: string | null
  isRunning: boolean
  isEditable: boolean
  canAlways: boolean
  result: { isOk: boolean; message: string; at: number } | null
}
export type Note = { file: string; title: string; message: string; session: string; at: number }
export type Snapshot = {
  at: number
  agents: Agent[]
  counts: { needs: number; working: number; done: number; idle: number; watching: number; monitors: number; proposals: number; notes: number }
  proposals: ProposalSummary[]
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
type Live = { snapshot: Snapshot | null; isUp: boolean; result: (Result & { actionId: string }) | null; tick: number }
let live: Live = { snapshot: null, isUp: false, result: null, tick: 0 }
const listeners = new Set<() => void>()
const emit = (next: Partial<Live>) => {
  live = { ...live, ...next, tick: live.tick + 1 }
  for (const l of listeners) l()
}

export function startLive(): void {
  D().onEvent(e => {
    if (e.type === 'snapshot') emit({ snapshot: e.data as Snapshot, isUp: true })
    else if (e.type === 'actionResult') {
      const { actionId, result } = e.data as { actionId: string; result: Result }
      emit({ result: { ...result, actionId } })
    }
    else if (e.type === 'connection') emit({ isUp: (e.data as { isUp: boolean }).isUp })
  })
  // The stream's first snapshot can come before the window listens.
  void D()
    .call('GET', '/v1/snapshot')
    .then(r => {
      if (r.status === 200 && !live.snapshot) emit({ snapshot: r.body as Snapshot, isUp: true })
    })
}

export function useLive(): Live {
  const [, set] = useState(0)
  useEffect(() => {
    const l = () => set(n => n + 1)
    listeners.add(l)
    return () => {
      listeners.delete(l)
    }
  }, [])
  return live
}

export const call = <T = unknown>(method: string, path: string, body?: unknown): Promise<Reply<T>> => D().call(method, path, body) as Promise<Reply<T>>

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

// Toasts: what an action did, for a few seconds.
type Toast = Result & { id: number }
let toast: Toast | null = null
const toastListeners = new Set<() => void>()
export function say(r: Result): void {
  if (!r.message) return
  const t = { ...r, id: Date.now() }
  toast = t
  for (const l of toastListeners) l()
  setTimeout(() => {
    if (toast === t) {
      toast = null
      for (const l of toastListeners) l()
    }
  }, 5000)
}
export function useToast(): Toast | null {
  const [, set] = useState(0)
  useEffect(() => {
    const l = () => set(n => n + 1)
    toastListeners.add(l)
    return () => {
      toastListeners.delete(l)
    }
  }, [])
  return toast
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
export async function act(method: string, path: string, body?: unknown): Promise<Result & { body: unknown }> {
  const sep = path.includes('?') ? '&' : '?'
  const waits = method !== 'GET' && !path.includes('wait=')
  const r = await call(method, waits ? `${path}${sep}wait=true` : path, body)
  const res = messageOf(r)
  say(res)
  acts++
  for (const f of actWatchers) f()
  return { ...res, body: r.body }
}

// A yes-or-no question in the window, in place of confirm(): Electron draws
// confirm() as a native box, out of the theme, and with no display at all
// (headless) it crashes. A new question answers the open one no.
export type Question = { text: string; yes: string; isDanger: boolean; answer: (yes: boolean) => void }
let question: Question | null = null
const questionListeners = new Set<() => void>()
export function ask(text: string, yes: string, isDanger = false): Promise<boolean> {
  question?.answer(false)
  return new Promise(resolve => {
    const q: Question = {
      text,
      yes,
      isDanger,
      answer: v => {
        if (question !== q) return
        question = null
        for (const l of questionListeners) l()
        resolve(v)
      },
    }
    question = q
    for (const l of questionListeners) l()
  })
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

// Stops a monitor once the user says yes, with the question x asks in the
// hub. dominusd doesn't ask again: it takes the call as the answer.
export async function stopMonitor(m: Pick<Monitor, 'key' | 'description'>, owner: string): Promise<Result | null> {
  if (!(await ask(`Stop monitor ${m.description}? ${owner} and its other monitors keep running.`, 'Stop monitor', true))) return null
  return act('POST', `/v1/monitors/${enc(m.key)}/stop`)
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

// Data a screen fetches, fetched again when dominusd says it changed (the
// snapshot's revs), after any action, and when asked.
export function useApi<T>(path: string | null, deps: unknown[] = []): { data: T | null; error: string | null; reload: () => void; isLoading: boolean } {
  // What was read is kept with the path it came from. Read again for the
  // same path, the old data stays up until the new arrives; for another path
  // (another agent) it is not that path's data, so there is none meanwhile.
  const [state, setState] = useState<{ path: string | null; data: T | null; error: string | null; isLoading: boolean }>({ path: null, data: null, error: null, isLoading: true })
  const [n, setN] = useState(0)
  const { result, snapshot } = useLive()
  const rev = revOf(path, snapshot?.revs)
  const acted = useActs()
  useEffect(() => {
    if (!path) return
    let gone = false
    setState(s => ({ ...s, isLoading: true }))
    void call<T>('GET', path).then(r => {
      if (gone) return
      if (r.status === 200) setState({ path, data: r.body, error: null, isLoading: false })
      else setState(s => ({ path, data: s.path === path ? s.data : null, error: messageOf(r).message, isLoading: false }))
    })
    return () => {
      gone = true
    }
  }, [path, n, result, acted, rev, ...deps])
  const isThis = state.path === path
  return { data: isThis ? state.data : null, error: isThis ? state.error : null, isLoading: !isThis || state.isLoading, reload: () => setN(x => x + 1) }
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
export function go(route: Route): void {
  // The sidebar stays as the user left it: only its toggle opens or folds it.
  setNav({ route, dialog: null })
}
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
    if (!named && first) setNav({ route: { ...nav.route, [key]: first } })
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
export function openAgent(a: Agent, tab?: string): void {
  if (a.state === 'done') void call('POST', `/v1/agents/${encodeURIComponent(a.id)}/seen`)
  setNav({ lastAgent: a.id })
  go({ screen: 'session', agentId: a.id, tab })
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

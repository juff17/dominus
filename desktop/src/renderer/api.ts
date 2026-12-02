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
}
export type Result = { isOk: boolean; message: string }
export type Reply<T = unknown> = { status: number; type: string; body: T }

// The latest snapshot, whether the stream is up, and the last action result.
type Live = { snapshot: Snapshot | null; isUp: boolean; result: Result | null; tick: number }
let live: Live = { snapshot: null, isUp: false, result: null, tick: 0 }
const listeners = new Set<() => void>()
const emit = (next: Partial<Live>) => {
  live = { ...live, ...next, tick: live.tick + 1 }
  for (const l of listeners) l()
}

export function startLive(): void {
  D().onEvent(e => {
    if (e.type === 'snapshot') emit({ snapshot: e.data as Snapshot, isUp: true })
    else if (e.type === 'actionResult') emit({ result: e.data as Result })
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

export async function act(method: string, path: string, body?: unknown): Promise<Result> {
  const sep = path.includes('?') ? '&' : '?'
  const waits = method !== 'GET' && !path.includes('wait=')
  const r = await call(method, waits ? `${path}${sep}wait=true` : path, body)
  const res = messageOf(r)
  say(res)
  acts++
  for (const f of actWatchers) f()
  return res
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

// Data a screen fetches, fetched again after any action and when asked.
export function useApi<T>(path: string | null, deps: unknown[] = []): { data: T | null; error: string | null; reload: () => void; isLoading: boolean } {
  // What was read is kept with the path it came from. Read again for the
  // same path, the old data stays up until the new arrives; for another path
  // (another agent) it is not that path's data, so there is none meanwhile.
  const [state, setState] = useState<{ path: string | null; data: T | null; error: string | null; isLoading: boolean }>({ path: null, data: null, error: null, isLoading: true })
  const [n, setN] = useState(0)
  const { result } = useLive()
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
  }, [path, n, result, acted, ...deps])
  const isThis = state.path === path
  return { data: isThis ? state.data : null, error: isThis ? state.error : null, isLoading: !isThis || state.isLoading, reload: () => setN(x => x + 1) }
}

// Where the app is. Screens are routes; New agent and the palette open over them.
export type Screen = 'board' | 'session' | 'monitors' | 'approvals' | 'tickets' | 'todo' | 'diagrams' | 'settings'
export type Route = { screen: Screen; agentId?: string; tab?: string; id?: string }
type Nav = { route: Route; dialog: null | 'newAgent' | 'palette'; newAgent: { folder?: string; prompt?: string } | null; sidebar: 'open' | 'shut' }
let nav: Nav = { route: { screen: 'board' }, dialog: null, newAgent: null, sidebar: 'open' }
const navListeners = new Set<() => void>()
const setNav = (next: Partial<Nav>) => {
  nav = { ...nav, ...next }
  for (const l of navListeners) l()
}
export function go(route: Route): void {
  // Session opens with the sidebar shut, to give the terminal room.
  setNav({ route, dialog: null, sidebar: route.screen === 'session' ? 'shut' : nav.route.screen === 'session' ? 'open' : nav.sidebar })
}
export const openDialog = (dialog: Nav['dialog'], newAgent: Nav['newAgent'] = null) => setNav({ dialog, newAgent })
export const toggleSidebar = () => setNav({ sidebar: nav.sidebar === 'open' ? 'shut' : 'open' })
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

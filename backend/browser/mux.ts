import { isRecord } from '../core/json.ts'
import { logger } from '../core/log.ts'

export const HOST_IDS = 1_000_000_000
const FOLLOWED = new Set(['Page.navigate', 'Page.reload', 'Page.bringToFront', 'Input.dispatchMouseEvent', 'Input.dispatchKeyEvent', 'Input.insertText', 'Input.dispatchTouchEvent'])
const ATTACHED = 'Target.attachedToTarget'
const DETACHED = 'Target.detachedFromTarget'

const log = logger('browser')

type Params = Record<string, unknown>
type Msg = { id?: unknown; method?: unknown; params?: unknown; sessionId?: unknown; result?: unknown; error?: unknown }
type Pending = { resolve: (r: Params) => void; reject: (e: Error) => void; attaching?: string }
type Held = { text: string; targetId: string; sessionId: string }

export type Mux = {
  fromBrowser: (text: string) => void
  fromClient: (text: string) => void
  attachClient: (send: (text: string) => void) => void
  detachClient: (isBrowserUp?: boolean) => void
  hasClient: () => boolean
  call: (method: string, params?: Params, sessionId?: string) => Promise<Params>
  own: (sessionId: string) => void
  disown: (sessionId: string) => void
  onEvent: (fn: (method: string, params: Params, sessionId: string) => void) => void
  onFollow: (fn: (targetId: string) => void) => void
  reset: () => void
}

const parse = (text: string): Msg | null => {
  try {
    const m: unknown = JSON.parse(text)
    return isRecord(m) ? m : null
  } catch {
    return null
  }
}

const paramsOf = (m: Msg): Params => (isRecord(m.params) ? m.params : {})
const textOf = (v: unknown): string => (typeof v === 'string' ? v : '')

export function mux(toBrowser: (text: string) => void): Mux {
  let client: ((text: string) => void) | null = null
  let next = HOST_IDS
  const pending = new Map<number, Pending>()
  const hostSessions = new Set<string>()
  const clientSessions = new Set<string>()
  const clientPages = new Map<string, string>()
  const clientAttaching = new Map<number, string>()
  const clientAsked = new Set<number>()
  let orphaned = new Map<number, string | null>()
  const hostAttaching = new Map<string, number>()
  let held: Held[] = []
  const onEvent: ((method: string, params: Params, sessionId: string) => void)[] = []
  const onFollow: ((targetId: string) => void)[] = []

  const toClient = (text: string) => client?.(text)
  const quiet = (method: string, params: Params) => call(method, params).catch(err => log.debug('client cleanup failed', { cmd: [method], err }))
  const follow = (targetId: string) => {
    for (const fn of onFollow) fn(targetId)
  }
  const call = (method: string, params: Params = {}, sessionId?: string): Promise<Params> =>
    new Promise((resolve, reject) => {
      const id = next++
      const attaching = method === 'Target.attachToTarget' && !sessionId ? textOf(params.targetId) : undefined
      if (attaching) hostAttaching.set(attaching, (hostAttaching.get(attaching) ?? 0) + 1)
      pending.set(id, { resolve, reject, attaching })
      toBrowser(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }))
    })
  const settleAttach = (targetId: string, sessionId: string) => {
    const n = (hostAttaching.get(targetId) ?? 1) - 1
    if (n > 0) hostAttaching.set(targetId, n)
    else hostAttaching.delete(targetId)
    if (sessionId) hostSessions.add(sessionId)
    const mine = held.filter(h => h.targetId === targetId && (h.sessionId === sessionId || !hostAttaching.has(targetId)))
    held = held.filter(h => !mine.includes(h))
    for (const h of mine) {
      if (h.sessionId === sessionId) continue
      tracked(ATTACHED, paramsOf(parse(h.text) ?? {}))
      toClient(h.text)
    }
  }
  const answered = (id: number, m: Msg) => {
    const p = pending.get(id)
    if (!p) return
    pending.delete(id)
    const result = isRecord(m.result) ? m.result : {}
    if (p.attaching !== undefined) settleAttach(p.attaching, isRecord(m.error) ? '' : textOf(result.sessionId))
    if (isRecord(m.error)) p.reject(new Error(textOf(m.error.message) || 'CDP error'))
    else p.resolve(result)
  }
  const tracked = (method: string, params: Params) => {
    const sid = textOf(params.sessionId)
    if (method === ATTACHED && sid) {
      clientSessions.add(sid)
      const info = isRecord(params.targetInfo) ? params.targetInfo : {}
      if (info.type === 'page') clientPages.set(sid, textOf(info.targetId))
    }
    if (method === DETACHED && sid) {
      clientSessions.delete(sid)
      clientPages.delete(sid)
    }
  }

  return {
    fromBrowser: text => {
      const m = parse(text)
      if (!m) return log.debug('browser message unreadable', { n: text.length })
      if (typeof m.id === 'number') {
        if (m.id >= HOST_IDS) return answered(m.id, m)
        if (orphaned.has(m.id)) {
          const wasAttach = orphaned.get(m.id) !== null
          orphaned.delete(m.id)
          const sid = isRecord(m.result) ? textOf(m.result.sessionId) : ''
          if (wasAttach && sid) void quiet('Target.detachFromTarget', { sessionId: sid })
          return
        }
        clientAsked.delete(m.id)
        const target = clientAttaching.get(m.id)
        if (target !== undefined) {
          clientAttaching.delete(m.id)
          const sid = isRecord(m.result) ? textOf(m.result.sessionId) : ''
          if (sid) {
            clientSessions.add(sid)
            clientPages.set(sid, target)
          }
        }
        return toClient(text)
      }
      const method = textOf(m.method)
      const params = paramsOf(m)
      const sid = textOf(m.sessionId)
      if (sid) {
        if (hostSessions.has(sid)) {
          for (const fn of onEvent) fn(method, params, sid)
          return
        }
        return toClient(text)
      }
      if (method === ATTACHED || method === DETACHED) {
        const inner = textOf(params.sessionId)
        if (hostSessions.has(inner)) {
          if (method === DETACHED) hostSessions.delete(inner)
          for (const fn of onEvent) fn(method, params, inner)
          return
        }
        const info = isRecord(params.targetInfo) ? params.targetInfo : {}
        const targetId = textOf(info.targetId)
        if (method === ATTACHED && hostAttaching.has(targetId)) return void held.push({ text, targetId, sessionId: inner })
        if (method === ATTACHED && !client && inner) return void quiet('Target.detachFromTarget', { sessionId: inner })
        tracked(method, params)
      }
      toClient(text)
    },
    fromClient: text => {
      const m = parse(text)
      if (m && typeof m.id === 'number' && m.id >= HOST_IDS) {
        return toClient(JSON.stringify({ id: m.id, error: { code: -32000, message: `ids from ${HOST_IDS} are kept for Dominus` } }))
      }
      if (m && typeof m.id === 'number') {
        clientAsked.add(m.id)
        orphaned.delete(m.id)
      }
      if (m) {
        const method = textOf(m.method)
        const params = paramsOf(m)
        const sid = textOf(m.sessionId)
        if (method === 'Target.attachToTarget' && !sid && params.flatten === true && typeof m.id === 'number') clientAttaching.set(m.id, textOf(params.targetId))
        if (method === 'Target.activateTarget' && !sid) follow(textOf(params.targetId))
        if (sid && FOLLOWED.has(method)) {
          const target = clientPages.get(sid)
          if (target) follow(target)
        }
      }
      toBrowser(text)
    },
    attachClient: send => {
      client = send
      clientAttaching.clear()
      clientAsked.clear()
    },
    detachClient: (isBrowserUp = true) => {
      client = null
      const left = [...clientSessions]
      orphaned = isBrowserUp ? new Map([...clientAsked].map(id => [id, clientAttaching.get(id) ?? null])) : new Map()
      clientSessions.clear()
      clientPages.clear()
      clientAttaching.clear()
      clientAsked.clear()
      if (!isBrowserUp) return
      for (const sessionId of left) void quiet('Target.detachFromTarget', { sessionId })
      void quiet('Target.setAutoAttach', { autoAttach: false, waitForDebuggerOnStart: false, flatten: true })
      void quiet('Target.setDiscoverTargets', { discover: false })
    },
    hasClient: () => client !== null,
    call,
    own: sid => void hostSessions.add(sid),
    disown: sid => void hostSessions.delete(sid),
    onEvent: fn => void onEvent.push(fn),
    onFollow: fn => void onFollow.push(fn),
    reset: () => {
      for (const p of pending.values()) p.reject(new Error('browser closed'))
      pending.clear()
      orphaned = new Map()
      clientAsked.clear()
      hostAttaching.clear()
      held = []
      hostSessions.clear()
      clientSessions.clear()
      clientPages.clear()
      clientAttaching.clear()
    },
  }
}

import { isRecord } from '../../core/json.ts'
import type { Logger } from '../../core/log.ts'
import { parseJson } from '../../core/parse.ts'

export type Params = Record<string, unknown>
type Waiting = { from: 'agent'; id: unknown } | { from: 'view'; method: string; resolve: (result: Params) => void; reject: (err: Error) => void }

const ANSWER_MS = 20_000
const ACTS = new Set(['Page.navigate', 'Page.bringToFront', 'Page.captureScreenshot'])

export type Split = {
  open: () => Promise<void>
  call: (method: string, params?: Params, sessionId?: string) => Promise<Params>
  onView: (fn: (method: string, params: Params, sessionId: string) => void) => void
  onActive: (fn: (targetId: string) => void) => void
  onSized: (fn: (targetId: string, isSized: boolean) => void) => void
  agent: (send: ((message: string) => void) | null) => void
  agentSays: (message: string) => void
  chromeSays: (message: string) => void
  end: () => void
}

const text = (v: unknown): string => (typeof v === 'string' ? v : '')

export function splitCdp(write: (message: string) => void, log: Logger, answerMs = ANSWER_MS): Split {
  const waiting = new Map<number, Waiting>()
  const own = new Set<string>()
  const pages = new Map<string, string>()
  let next = 0
  let browser = ''
  let isEnded = false
  let toAgent: ((message: string) => void) | null = null
  let view: (method: string, params: Params, sessionId: string) => void = () => {}
  let active: (targetId: string) => void = () => {}
  let sized: (targetId: string, isSized: boolean) => void = () => {}

  const read = (message: string): Params | null => {
    const parsed = parseJson(message)
    if (parsed.ok && isRecord(parsed.value)) return parsed.value
    log.warn('browser message unreadable', { err: parsed.ok ? 'not an object' : parsed.err, size: message.length })
    return null
  }

  const send = (method: string, params: Params, sessionId: string | undefined): Promise<Params> => {
    if (isEnded) return Promise.reject(new Error('the browser stopped'))
    const id = ++next
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        waiting.delete(id)
        reject(new Error(`${method}: the browser didn’t answer`))
      }, answerMs)
      timer.unref()
      const settle = <T>(done: (value: T) => void) => (value: T) => {
        clearTimeout(timer)
        done(value)
      }
      waiting.set(id, { from: 'view', method, resolve: settle(resolve), reject: settle(reject) })
      write(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }))
    })
  }

  return {
    open: async () => {
      const r = await send('Target.attachToBrowserTarget', {}, undefined)
      browser = text(r.sessionId)
      own.add(browser)
    },
    call: (method, params = {}, sessionId = browser) => send(method, params, sessionId),
    onView: fn => {
      view = fn
    },
    onActive: fn => {
      active = fn
    },
    onSized: fn => {
      sized = fn
    },
    agent: to => {
      toAgent = to
    },
    agentSays: message => {
      const m = read(message)
      if (!m || isEnded) return
      const page = pages.get(text(m.sessionId))
      const method = text(m.method)
      if (page && method === 'Emulation.setDeviceMetricsOverride') sized(page, true)
      if (page && method === 'Emulation.clearDeviceMetricsOverride') sized(page, false)
      const id = ++next
      waiting.set(id, { from: 'agent', id: m.id })
      write(JSON.stringify({ ...m, id }))
      if (page && (ACTS.has(method) || method.startsWith('Input.'))) active(page)
    },
    chromeSays: message => {
      const m = read(message)
      if (!m) return
      if (typeof m.id === 'number') {
        const w = waiting.get(m.id)
        if (!w) return
        waiting.delete(m.id)
        if (w.from === 'agent') toAgent?.(JSON.stringify({ ...m, id: w.id }))
        else if (isRecord(m.error)) w.reject(new Error(`${w.method}: ${text(m.error.message)}`))
        else w.resolve(isRecord(m.result) ? m.result : {})
        return
      }
      const method = text(m.method)
      const params = isRecord(m.params) ? m.params : {}
      const sessionId = text(m.sessionId)
      const child = text(params.sessionId)
      if (own.has(sessionId)) {
        if (method === 'Target.attachedToTarget') own.add(child)
        view(method, params, sessionId)
        return
      }
      if (method.startsWith('Target.') && child && own.has(child)) return
      const info = isRecord(params.targetInfo) ? params.targetInfo : {}
      if (method === 'Target.attachedToTarget' && info.type === 'page') pages.set(child, text(info.targetId))
      if (method === 'Target.detachedFromTarget') pages.delete(child)
      toAgent?.(message)
    },
    end: () => {
      isEnded = true
      toAgent = null
      for (const w of waiting.values()) if (w.from === 'view') w.reject(new Error('the browser stopped'))
      waiting.clear()
    },
  }
}

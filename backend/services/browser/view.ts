import { isRecord } from '../../core/json.ts'
import { type Logger, warnOnce } from '../../core/log.ts'
import { SCALE } from './chrome.ts'
import { type Input, type Size, keyEvent } from './input.ts'
import type { Params, Split } from './split.ts'

const ACK_MS = 100
const QUALITY = 85

export type Frame = { data: string; width: number; height: number }
type Tab = { id: string; title: string; url: string }
type Dialog = { kind: string; message: string }
export type Page = { tabs: Tab[]; tab: string; dialog: Dialog | null }

export type PageView = {
  start: () => Promise<void>
  page: () => Page
  watch: (isWatched: boolean) => void
  resize: (size: Size) => void
  act: (input: Input) => Promise<boolean>
  settled: () => Promise<void>
}

export type ViewOutput = { changed: () => void; frame: (frame: Frame) => void }

const text = (v: unknown): string => (typeof v === 'string' ? v : '')

export function pageView(split: Split, out: ViewOutput, log: Logger): PageView {
  const tabs = new Map<string, Tab>()
  const ownSize = new Set<string>()
  let isFitted = false
  let shown = ''
  let session = ''
  let size: Size | null = null
  let isWatched = false
  let isCasting = false
  let dialog: Dialog | null = null
  let queue: Promise<void> = Promise.resolve()

  const tried = (what: string, run: () => Promise<unknown>): Promise<boolean> =>
    run().then(
      () => true,
      (err: unknown) => {
        log.warn('browser step failed', { id: what, err })
        return false
      },
    )

  const later = (what: string, run: () => Promise<unknown>): Promise<boolean> => {
    const step = queue.then(() => tried(what, run))
    queue = step.then(() => {})
    return step
  }

  const onPage = (method: string, params: Params = {}) => split.call(method, params, session)

  const sent = (method: string, params: Params) => void onPage(method, params).catch((err: unknown) => warnOnce(log, 'browser input failed', err, { id: method }))

  async function cast(): Promise<void> {
    if (!session) return
    if (isCasting) {
      isCasting = false
      await onPage('Page.stopScreencast')
    }
    if (!isWatched) return
    await onPage('Page.startScreencast', { format: 'jpeg', quality: QUALITY, ...(size ? { maxWidth: size.pixelWidth, maxHeight: size.pixelHeight } : {}) })
    isCasting = true
  }

  async function fit(): Promise<void> {
    if (!session) return
    if (isWatched && size && !ownSize.has(shown)) {
      isFitted = true
      await onPage('Emulation.setDeviceMetricsOverride', { width: size.width, height: size.height, deviceScaleFactor: SCALE, mobile: false })
    } else if (isFitted) {
      isFitted = false
      await onPage('Emulation.clearDeviceMetricsOverride')
    }
  }

  async function redraw(): Promise<void> {
    await fit()
    await cast()
  }

  async function show(targetId: string): Promise<void> {
    if (targetId === shown || !tabs.has(targetId)) return
    const was = session
    session = ''
    isCasting = false
    isFitted = false
    dialog = null
    shown = targetId
    try {
      if (was) await split.call('Target.detachFromTarget', { sessionId: was }).catch((err: unknown) => log.debug('browser tab already gone', { err }))
      const r = await split.call('Target.attachToTarget', { targetId, flatten: true })
      session = text(r.sessionId)
      await onPage('Page.enable')
      await onPage('Page.bringToFront')
      await redraw()
    } catch (err) {
      shown = ''
      session = ''
      throw err
    } finally {
      out.changed()
    }
  }

  const follow = (targetId: string) => void later('show', () => show(targetId))

  function onTarget(info: Params): void {
    if (info.type !== 'page') return
    const id = text(info.targetId)
    const isNew = !tabs.has(id)
    tabs.set(id, { id, title: text(info.title), url: text(info.url) })
    if (!shown || (isNew && info.openerId === shown)) follow(id)
    out.changed()
  }

  function onGone(targetId: string): void {
    if (!tabs.delete(targetId)) return
    if (targetId === shown) {
      shown = ''
      session = ''
      isCasting = false
      const other = [...tabs.keys()].at(-1)
      if (other) follow(other)
    }
    out.changed()
  }

  split.onActive(targetId => {
    if (targetId !== shown) follow(targetId)
  })

  split.onSized((targetId, isSized) => {
    if (!isSized) {
      ownSize.delete(targetId)
      if (targetId === shown) void later('fit', fit)
      return
    }
    ownSize.add(targetId)
    if (targetId !== shown || !isFitted) return
    isFitted = false
    sent('Emulation.clearDeviceMetricsOverride', {})
  })

  split.onView((method, params, from) => {
    if (method === 'Target.targetCreated' || method === 'Target.targetInfoChanged') return onTarget(isRecord(params.targetInfo) ? params.targetInfo : {})
    if (method === 'Target.targetDestroyed') return onGone(text(params.targetId))
    if (from !== session) return
    if (method === 'Page.screencastFrame') {
      const meta = isRecord(params.metadata) ? params.metadata : {}
      out.frame({ data: text(params.data), width: Number(meta.deviceWidth) || 0, height: Number(meta.deviceHeight) || 0 })
      setTimeout(() => void split.call('Page.screencastFrameAck', { sessionId: params.sessionId }, from).catch((err: unknown) => log.debug('browser frame not acked', { err })), ACK_MS)
    } else if (method === 'Page.javascriptDialogOpening') {
      dialog = { kind: text(params.type), message: text(params.message) }
      out.changed()
    } else if (method === 'Page.javascriptDialogClosed') {
      dialog = null
      out.changed()
    }
  })

  async function move(by: number): Promise<void> {
    const r = await onPage('Page.getNavigationHistory')
    const entries = Array.isArray(r.entries) ? r.entries : []
    const entry: unknown = entries[Number(r.currentIndex) + by]
    if (isRecord(entry)) await onPage('Page.navigateToHistoryEntry', { entryId: entry.id })
  }

  async function run(input: Input): Promise<void> {
    if (input.type === 'tab') return show(input.id)
    if (input.type === 'navigate' && !session) {
      const r = await split.call('Target.createTarget', { url: input.url })
      const id = text(r.targetId)
      if (!tabs.has(id)) tabs.set(id, { id, title: '', url: input.url })
      return show(id)
    }
    if (!session) return
    switch (input.type) {
      case 'mouse': {
        const { type: _, event, ...at } = input
        sent('Input.dispatchMouseEvent', { type: event, ...at })
        break
      }
      case 'key':
        sent('Input.dispatchKeyEvent', keyEvent(input))
        break
      case 'text':
        sent('Input.insertText', { text: input.text })
        break
      case 'navigate':
        sent('Page.navigate', { url: input.url })
        break
      case 'back':
        await move(-1)
        break
      case 'forward':
        await move(1)
        break
      case 'reload':
        await onPage('Page.reload')
        break
      case 'dialog':
        await onPage('Page.handleJavaScriptDialog', { accept: input.isAccepted })
        break
    }
  }

  return {
    start: async () => {
      await split.call('Target.setDiscoverTargets', { discover: true })
      await queue
    },
    page: () => ({ tabs: [...tabs.values()], tab: shown, dialog }),
    watch: next => {
      if (next === isWatched && !next) return
      isWatched = next
      void later('watch', redraw)
    },
    resize: next => {
      if (size && size.width === next.width && size.height === next.height && size.pixelWidth === next.pixelWidth && size.pixelHeight === next.pixelHeight) return
      size = next
      void later('resize', redraw)
    },
    act: input => {
      if (input.type === 'size') return Promise.resolve(true)
      if (input.type === 'dialog') return tried(input.type, () => run(input))
      return later(input.type, () => run(input))
    },
    settled: () => queue,
  }
}

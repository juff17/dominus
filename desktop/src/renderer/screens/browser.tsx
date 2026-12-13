import { useEffect, useRef, useState } from 'preact/hooks'
import { type Agent, D } from '../api.ts'
import { Empty } from '../ui.tsx'

type Tab = { id: string; url: string; title: string }
type Frame = { data: string; width: number; height: number }
type ViewEvent = { type: 'state'; isRunning: boolean } | ({ type: 'tabs'; tabs: Tab[]; active: string | null; isFollowing: boolean }) | ({ type: 'frame' } & Frame)

const PAGE = Math.random().toString(36).slice(2, 8)
let next = 0
const MOVE_MS = 33

const BUTTON = ['left', 'middle', 'right'] as const
const modifiersOf = (e: MouseEvent | KeyboardEvent | WheelEvent): number => (e.altKey ? 1 : 0) | (e.ctrlKey ? 2 : 0) | (e.metaKey ? 4 : 0) | (e.shiftKey ? 8 : 0)
const textOf = (e: KeyboardEvent): string => (e.key === 'Enter' ? '\r' : e.key.length === 1 && !e.ctrlKey && !e.metaKey ? e.key : '')

export function BrowserTab({ a, isShown }: { a: Agent; isShown: boolean }) {
  const [id] = useState(() => `b${PAGE}-${++next}`)
  const [why, setWhy] = useState('')
  const [isRunning, setRunning] = useState<boolean | null>(null)
  const [tabs, setTabs] = useState<{ tabs: Tab[]; active: string | null; isFollowing: boolean }>({ tabs: [], active: null, isFollowing: true })
  const [frame, setFrame] = useState<Frame | null>(null)
  const [n, setN] = useState(0)
  const img = useRef<HTMLImageElement>(null)
  const surface = useRef<HTMLDivElement>(null)
  const lastMove = useRef(0)

  useEffect(() => {
    if (!isShown) return
    let gone = false
    const offEvent = D().browser.onEvent((bid, raw) => {
      if (bid !== id || gone) return
      const e = raw as ViewEvent
      if (e.type === 'state') {
        setRunning(e.isRunning)
        if (!e.isRunning) setFrame(null)
      }
      if (e.type === 'tabs') setTabs({ tabs: e.tabs, active: e.active, isFollowing: e.isFollowing })
      if (e.type === 'frame') setFrame({ data: e.data, width: e.width, height: e.height })
    })
    const offEnd = D().browser.onEnd((bid, reason) => {
      if (bid !== id || gone) return
      setRunning(null)
      setFrame(null)
      setWhy(reason ? `The browser view closed: ${reason}` : 'The session browser closed with its session.')
    })
    setWhy('')
    D()
      .browser.watch(id, a.id)
      .then(
        problem => {
          if (!gone && problem) setWhy(problem)
        },
        (err: unknown) => {
          if (!gone) setWhy(`The session browser can't be reached: ${err instanceof Error ? err.message : String(err)}`)
        },
      )
    return () => {
      gone = true
      offEvent()
      offEnd()
      D().browser.close(id)
    }
  }, [a.id, isShown, n])

  const send = (e: object) => void D().browser.input(id, e)
  const at = (e: MouseEvent): { x: number; y: number } | null => {
    const el = img.current
    if (!el || !frame?.width || !frame.height) return null
    const r = el.getBoundingClientRect()
    const x = ((e.clientX - r.left) * frame.width) / r.width
    const y = ((e.clientY - r.top) * frame.height) / r.height
    return x >= 0 && y >= 0 && x <= frame.width && y <= frame.height ? { x, y } : null
  }
  const mouse = (action: 'down' | 'up' | 'move') => (e: MouseEvent) => {
    const p = at(e)
    if (!p) return
    if (action === 'move') {
      const now = performance.now()
      if (now - lastMove.current < MOVE_MS) return
      lastMove.current = now
    }
    if (action === 'down') surface.current?.focus()
    const button = action === 'move' ? (e.buttons & 1 ? 'left' : e.buttons & 4 ? 'middle' : e.buttons & 2 ? 'right' : 'none') : (BUTTON[e.button] ?? 'left')
    send({ type: 'mouse', action, ...p, button, clicks: action === 'move' ? 0 : Math.min(3, Math.max(1, e.detail)), modifiers: modifiersOf(e) })
    e.preventDefault()
  }
  const key = (action: 'down' | 'up') => (e: KeyboardEvent) => {
    if (e.key.length > 40) return
    send({ type: 'key', action, key: e.key, code: e.code, text: action === 'down' ? textOf(e) : '', keyCode: e.keyCode, modifiers: modifiersOf(e) })
    e.preventDefault()
  }
  const active = tabs.tabs.find(t => t.id === tabs.active)

  if (why)
    return (
      <div class="term browser-pane" hidden={!isShown} style={{ display: isShown ? 'flex' : 'none', alignItems: 'center', justifyContent: 'center', flexDirection: 'column', gap: 10 }}>
        <span class="sub">{why}</span>
        <button type="button" class="b b-line" onClick={() => setN(x => x + 1)}>
          Try again
        </button>
      </div>
    )
  return (
    <div class="term browser-pane" hidden={!isShown} style={{ display: isShown ? 'flex' : 'none' }}>
      <div class="browser-bar">
        <button type="button" class="icon-btn" aria-label="Back" title="Back" disabled={!frame} onClick={() => send({ type: 'nav', action: 'back' })}>
          ←
        </button>
        <button type="button" class="icon-btn" aria-label="Forward" title="Forward" disabled={!frame} onClick={() => send({ type: 'nav', action: 'forward' })}>
          →
        </button>
        <button type="button" class="icon-btn" aria-label="Reload" title="Reload" disabled={!frame} onClick={() => send({ type: 'nav', action: 'reload' })}>
          ↻
        </button>
        <span class="mono ellipsis grow browser-url" title={active?.url}>
          {active?.url ?? (isRunning ? 'No page open' : '')}
        </span>
        {tabs.tabs.length > 1 && (
          <select class="browser-tabs" aria-label="Page shown" value={tabs.isFollowing ? '' : (tabs.active ?? '')} onChange={e => void D().browser.pick(id, (e.currentTarget as HTMLSelectElement).value || null)}>
            <option value="">Follow the agent</option>
            {tabs.tabs.map(t => (
              <option key={t.id} value={t.id}>
                {t.title || t.url}
              </option>
            ))}
          </select>
        )}
        {tabs.tabs.length <= 1 && isRunning && <span class="sub browser-follow">{tabs.isFollowing ? 'Following the agent' : 'Pinned'}</span>}
      </div>
      {frame ? (
        <div
          ref={surface}
          class="browser-view"
          role="application"
          aria-label="The agent's browser: click into it to take over"
          // biome-ignore lint/a11y/noNoninteractiveTabindex: a remote screen that takes every key and click, which WAI-ARIA's application role is for
          tabIndex={0}
          onMouseDown={mouse('down')}
          onMouseUp={mouse('up')}
          onMouseMove={mouse('move')}
          onContextMenu={e => e.preventDefault()}
          onWheel={e => {
            const p = at(e)
            if (p) send({ type: 'wheel', ...p, dx: e.deltaX, dy: e.deltaY })
            e.preventDefault()
          }}
          onKeyDown={key('down')}
          onKeyUp={key('up')}
          onPaste={e => {
            const text = e.clipboardData?.getData('text') ?? ''
            if (text) send({ type: 'text', text: text.slice(0, 10_000) })
            e.preventDefault()
          }}
        >
          <img ref={img} class="browser-frame" src={`data:image/jpeg;base64,${frame.data}`} alt={active ? `The agent's browser showing ${active.title || active.url}` : "The agent's browser"} draggable={false} />
        </div>
      ) : (
        <div class="browser-view">
          <Empty>{isRunning === null ? 'Connecting to the session browser…' : isRunning ? 'Waiting for the page to draw…' : 'The browser opens when the agent first uses Playwright. It shows here live, and you can click into it to take over.'}</Empty>
        </div>
      )}
    </div>
  )
}

import { useRef, useState } from 'preact/hooks'
import { bad } from '../../../../backend/core/result.ts'
import type { BrowserState } from '../../../../backend/services/browser/hub.ts'
import { webAddress } from '../../../../backend/services/browser/address.ts'
import type { Input } from '../../../../backend/services/browser/input.ts'
import type { Frame } from '../../../../backend/services/browser/view.ts'
import { type Agent, D, messageOf, say } from '../api.ts'
import { modifiersOf, pagePoint, queued, sizeFor } from '../browsermodel.ts'
import { Button, IconButton } from '../button.tsx'
import { useDom, useSync } from '../effects.ts'
import { send as ask } from '../endpoints.ts'
import { ICON } from '../icons.tsx'
import { nameOf } from './board.tsx'

const MOST_AT_ONCE = 200
const BUTTON = ['left', 'middle', 'right', 'back', 'forward'] as const
const NOTHING: BrowserState = { isRunning: false, problem: null, tabs: [], tab: '', dialog: null }
const PROBLEM = {
  'no-chrome': 'No Google Chrome or Chromium was found. Install one, then try again.',
  failed: 'The browser didn’t start. Dominus’s log says why.',
  step: 'The browser couldn’t do that. Dominus’s log says why.',
}

function useSender(agentId: string): (input: Input) => void {
  const waiting = useRef<Input[]>([])
  const isSending = useRef(false)
  async function flush(): Promise<void> {
    isSending.current = true
    while (waiting.current.length) {
      const events = waiting.current.splice(0, MOST_AT_ONCE)
      // ast-grep-ignore: await-in-loop
      const r = await ask('POST /v1/agents/{agentId}/browser/input', { agentId }, { events })
      if (r.status === 0 || r.status >= 300) say(messageOf(r))
    }
    isSending.current = false
  }
  return input => {
    waiting.current = queued(waiting.current, input)
    if (!isSending.current) void flush()
  }
}

export function SessionBrowser({ a }: { a: Agent }) {
  const send = useSender(a.id)
  const stage = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const address = useRef<HTMLInputElement>(null)
  const page = useRef({ width: 0, height: 0 })
  const size = useRef<Input | null>(null)
  const cleared = useRef(0)
  const pending = useRef<Frame | null>(null)
  const isDrawing = useRef(false)
  const [state, setState] = useState(NOTHING)
  const [hasFrame, setHasFrame] = useState(false)
  const [typed, setTyped] = useState<string | null>(null)
  const [lost, setLost] = useState('')

  function clear(): void {
    cleared.current++
    pending.current = null
    canvas.current?.getContext('2d')?.clearRect(0, 0, canvas.current.width, canvas.current.height)
    setHasFrame(false)
  }

  async function paint(frame: Frame): Promise<void> {
    const turn = cleared.current
    const picture = await createImageBitmap(new Blob([Uint8Array.fromBase64(frame.data)], { type: 'image/jpeg' }))
    const el = canvas.current
    if (el && turn === cleared.current) {
      if (el.width !== picture.width || el.height !== picture.height) {
        el.width = picture.width
        el.height = picture.height
      }
      el.getContext('2d')?.drawImage(picture, 0, 0)
      page.current = { width: frame.width, height: frame.height }
      setHasFrame(true)
    }
    picture.close()
  }

  async function draw(frame: Frame): Promise<void> {
    pending.current = frame
    if (isDrawing.current) return
    isDrawing.current = true
    try {
      while (pending.current) {
        const next = pending.current
        pending.current = null
        // ast-grep-ignore: await-in-loop
        await paint(next)
      }
    } finally {
      isDrawing.current = false
    }
  }

  useSync(() => {
    const off = D().browser.onEvent((from, e) => {
      if (from !== a.id) return
      if (e.type === 'state') {
        const next = e.data as BrowserState
        setState(next)
        if (!next.isRunning || !next.tab) clear()
      } else if (e.type === 'frame') void draw(e.data as Frame).catch((err: unknown) => say(bad(`Couldn’t draw the page: ${err instanceof Error ? err.message : String(err)}`)))
      else if (e.type === 'connection') {
        const { isUp, err: why } = e.data as { isUp: boolean; err?: string }
        setLost(isUp ? '' : `Lost the browser’s picture: ${why ?? 'no answer'}. Trying again.`)
        if (!isUp) {
          setState(NOTHING)
          clear()
        } else if (size.current) send(size.current)
      }
    })
    D().browser.open(a.id)
    return () => {
      off()
      D().browser.close(a.id)
    }
  }, [a.id])

  useDom(
    stage,
    el => {
      const watch = new ResizeObserver(([entry]) => {
        const css = entry.contentBoxSize[0]
        const pixels = entry.devicePixelContentBoxSize[0]
        const next = sizeFor(css.inlineSize, css.blockSize, pixels.inlineSize, pixels.blockSize)
        if (!next) return
        size.current = { type: 'size', ...next }
        send(size.current)
      })
      watch.observe(el, { box: 'device-pixel-content-box' })
      return () => watch.disconnect()
    },
    [a.id],
  )

  const mouse = (event: 'mousePressed' | 'mouseReleased' | 'mouseMoved' | 'mouseWheel', e: MouseEvent, deltaX = 0, deltaY = 0) => {
    const box = stage.current?.getBoundingClientRect()
    const at = box && pagePoint(e.clientX - box.left, e.clientY - box.top, box, page.current)
    if (!at) return
    const button = event === 'mousePressed' || event === 'mouseReleased' ? (BUTTON[e.button] ?? 'none') : e.buttons & 1 ? 'left' : 'none'
    send({ type: 'mouse', event, ...at, button, buttons: e.buttons, clickCount: event === 'mouseMoved' || event === 'mouseWheel' ? 0 : e.detail, modifiers: modifiersOf(e), deltaX, deltaY })
  }

  const key = (isDown: boolean, e: KeyboardEvent) => {
    const isCommand = e.ctrlKey || e.metaKey
    const letter = e.key.toLowerCase()
    if (isCommand && (letter === 'v' || e.key === 'Tab')) return
    e.preventDefault()
    e.stopPropagation()
    if (isCommand && letter === 'l') {
      address.current?.select()
      return
    }
    send({ type: 'key', isDown, key: e.key, code: e.code, keyCode: e.keyCode, modifiers: modifiersOf(e) })
  }

  const shown = state.tabs.find(t => t.id === state.tab)
  const url = shown?.url === 'about:blank' ? '' : (shown?.url ?? '')
  const says = lost || (state.problem ? PROBLEM[state.problem] : state.tab ? '' : `${nameOf(a)} has no page open. Type an address to open one yourself.`)

  return (
    <div class="browser">
      <div class="browser-bar">
        <IconButton icon={ICON.stepLeft} label="Back" disabled={!state.isRunning} onClick={() => send({ type: 'back' })} />
        <IconButton icon={ICON.stepRight} label="Forward" disabled={!state.isRunning} onClick={() => send({ type: 'forward' })} />
        <IconButton icon={ICON.refresh} label="Reload" disabled={!state.isRunning} onClick={() => send({ type: 'reload' })} />
        <form
          onSubmit={e => {
            e.preventDefault()
            if (!typed?.trim()) return
            if (!webAddress(typed)) return say(bad('That isn’t a web address.'))
            send({ type: 'navigate', url: typed })
            setTyped(null)
            canvas.current?.focus()
          }}
        >
          <input ref={address} class="field" aria-label="Address" placeholder="Address" spellcheck={false} value={typed ?? url} onInput={e => setTyped(e.currentTarget.value)} onBlur={() => !typed && setTyped(null)} />
        </form>
        {state.tabs.length > 1 && (
          <select class="field" aria-label="Page" value={state.tab} onChange={e => send({ type: 'tab', id: e.currentTarget.value })}>
            {state.tabs.map(t => (
              <option key={t.id} value={t.id}>
                {t.title || t.url}
              </option>
            ))}
          </select>
        )}
      </div>
      {state.dialog && (
        <div class="browser-asks" role="alert">
          <span>The page says: {state.dialog.message}</span>
          <Button size="small" onClick={() => send({ type: 'dialog', isAccepted: false })}>
            Cancel
          </Button>
          <Button size="small" kind="main" onClick={() => send({ type: 'dialog', isAccepted: true })}>
            OK
          </Button>
        </div>
      )}
      <div ref={stage} class="browser-stage">
        <canvas
          ref={canvas}
          aria-label={`${nameOf(a)}’s browser. Ctrl+L moves to the URL bar.`}
          tabIndex={0}
          onMouseDown={e => {
            e.preventDefault()
            e.currentTarget.focus()
            mouse('mousePressed', e)
          }}
          onMouseUp={e => mouse('mouseReleased', e)}
          onMouseMove={e => mouse('mouseMoved', e)}
          onWheel={e => {
            e.preventDefault()
            mouse('mouseWheel', e, e.deltaX, e.deltaY)
          }}
          onContextMenu={e => e.preventDefault()}
          onKeyDown={e => key(true, e)}
          onKeyUp={e => key(false, e)}
          onPaste={e => {
            e.preventDefault()
            const text = e.clipboardData?.getData('text/plain')
            if (text) send({ type: 'text', text })
          }}
        />
        {!hasFrame && says && <p>{says}</p>}
      </div>
    </div>
  )
}

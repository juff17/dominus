import { useEffect, useRef, useState } from 'preact/hooks'
import { COLS, type Cell, type Change, GAP_PX, type Grid, type Layout, MAX_UNDO, ROW_PX, START, WIDGETS, WidgetGroup, type WidgetType, addWidget, cellsOf, defaultOption, editLayout, gridOf, heightPx, kindOf, pitchPx, removeWidget, sameLayout, setOption, sizeFor } from '../../../../../backend/services/hub/layout.ts'
import { State, call, go, messageOf, useApi, useLive } from '../../api.ts'
import { ICON, Icon } from '../../ui.tsx'
import { type Chrome, Guard, type MenuChoice } from './frame.tsx'
import { PeekPanel } from './panel.tsx'
import { OPENS, type Peek, VIEWS, useNeedsCount } from './widgets.tsx'

type HubView = Layout & { isDefault: boolean }
type Failed = { message: string; retry: () => void }
type Notice = { text: string; back: Layout }
type Hold = { id: string; how: 'move' | 'size' }

const NOTICE_MS = 8000
const EDIT_ROOM_ROWS = 6
const EDGE_PX = 10
const ARROWS: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }

const stripped = (v: HubView): Layout => ({ version: v.version, widgets: v.widgets })

function useSize(): [(el: HTMLElement | null) => void, number] {
  const [width, setWidth] = useState(0)
  const seen = useRef<{ el: HTMLElement | null; o: ResizeObserver | null }>({ el: null, o: null })
  const ref = useRef((el: HTMLElement | null) => {
    if (seen.current.el === el) return
    seen.current.o?.disconnect()
    seen.current = { el, o: null }
    if (!el) return
    const o = new ResizeObserver(([e]) => setWidth(Math.floor(e?.contentRect.width ?? 0)))
    o.observe(el)
    seen.current.o = o
  }).current
  useEffect(() => () => seen.current.o?.disconnect(), [])
  return [ref, width]
}

export function Hub() {
  const read = useApi<HubView>('/v1/hub')
  const { snapshot } = useLive()
  const [layout, setLayout] = useState<Layout | null>(null)
  const [editing, setEditing] = useState(false)
  const [past, setPast] = useState<Layout[]>([])
  const [hold, setHold] = useState<Hold | null>(null)
  const [adding, setAdding] = useState(false)
  const [failed, setFailed] = useState<Failed | null>(null)
  const [notice, setNotice] = useState<Notice | null>(null)
  const [peek, setPeek] = useState<Peek | null>(null)
  const [measure, width] = useSize()
  const seen = useRef('')
  const dragging = useRef(false)
  const queue = useRef<Promise<unknown>>(Promise.resolve())
  const latest = useRef(0)

  useEffect(() => {
    const got = read.data ? stripped(read.data) : read.error && !layout ? START : null
    if (!got || dragging.current) return
    const text = JSON.stringify(got)
    if (text === seen.current) return
    seen.current = text
    setLayout(got)
  }, [read.data, read.error])

  useEffect(() => {
    if (!notice) return
    const id = setTimeout(() => setNotice(null), NOTICE_MS)
    return () => clearTimeout(id)
  }, [notice])

  const grid: Grid = gridOf(width)
  const cols = COLS[grid]
  const inner = Math.max(0, width - EDGE_PX * 2)
  const pitch = pitchPx(inner, cols)
  const counts = useNeedsCount()

  const send = (run: () => Promise<{ ok: boolean; message: string; saved?: Layout }>, retry: () => void) => {
    const n = ++latest.current
    queue.current = queue.current.then(async () => {
      const r = await run()
      if (n !== latest.current) return
      if (!r.ok) {
        setFailed({ message: r.message, retry })
        return
      }
      setFailed(null)
      if (r.saved && !dragging.current) {
        const text = JSON.stringify(r.saved)
        if (text !== seen.current) {
          seen.current = text
          setLayout(r.saved)
        }
      }
    })
  }

  const save = (next: Layout, before?: Layout) => {
    if (before) setPast(p => [...p, before].slice(-MAX_UNDO))
    setLayout(next)
    seen.current = JSON.stringify(next)
    const put = async () => {
      const r = await call<HubView>('PUT', '/v1/hub', next)
      return r.status === 200 ? { ok: true, message: '', saved: stripped(r.body) } : { ok: false, message: messageOf(r).message }
    }
    send(put, () => save(next))
  }

  const reset = () => {
    if (!layout) return
    setPast(p => [...p, layout].slice(-MAX_UNDO))
    setLayout(START)
    seen.current = JSON.stringify(START)
    const del = async () => {
      const r = await call('DELETE', '/v1/hub')
      return r.status === 204 ? { ok: true, message: '' } : { ok: false, message: messageOf(r).message }
    }
    send(del, reset)
  }

  if (!layout || !width) {
    return (
      <main class="hub" aria-label="Hub" ref={measure}>
        <HubHead counts={counts} editing={false} canUndo={false} edit={() => {}} done={() => {}} undo={() => {}} reset={() => {}} adding={false} setAdding={() => {}} add={() => {}} layout={null} />
      </main>
    )
  }

  const cells = cellsOf(layout, grid)
  const bottom = Math.max(1, ...cells.map(c => c.y + c.h))
  const undo = () => {
    const prev = past[past.length - 1]
    if (!prev) return
    setPast(past.slice(0, -1))
    save(prev)
  }
  const drop = (id: string) => {
    const w = layout.widgets.find(x => x.id === id)
    const k = w && kindOf(w.type)
    save(removeWidget(layout, id), editing ? layout : undefined)
    setNotice({ text: `${k?.name ?? 'Widget'} removed`, back: layout })
    setPeek(null)
  }
  const add = (type: WidgetType) => {
    const next = addWidget(layout, type)
    save(next, layout)
    setAdding(false)
  }
  const drag = (cell: Cell, how: Hold['how']) => (e: PointerEvent) => {
    if (e.button) return
    e.preventDefault()
    const from = layout
    const x0 = e.clientX
    const y0 = e.clientY
    let now = from
    dragging.current = true
    setHold({ id: cell.id, how })
    const view = (e.currentTarget as HTMLElement).ownerDocument.defaultView ?? window
    const move = (ev: PointerEvent) => {
      const dx = Math.round((ev.clientX - x0) / pitch)
      const dy = Math.round((ev.clientY - y0) / ROW_PX)
      const change: Change = how === 'move' ? { x: cell.x + dx, y: cell.y + dy } : { w: cell.w + dx, h: cell.h + dy }
      now = editLayout(from, grid, cell.id, change)
      setLayout(now)
    }
    const up = () => {
      view.removeEventListener('pointermove', move)
      view.removeEventListener('pointerup', up)
      view.removeEventListener('pointercancel', up)
      dragging.current = false
      setHold(null)
      if (!sameLayout(now, from)) save(now, from)
    }
    view.addEventListener('pointermove', move)
    view.addEventListener('pointerup', up)
    view.addEventListener('pointercancel', up)
  }
  const keys = (cell: Cell) => (e: KeyboardEvent) => {
    const k = ARROWS[e.key]
    if (!k) return
    e.preventDefault()
    const [dx, dy] = k
    let next = layout
    for (let step = 1; step <= bottom + 1 && sameLayout(next, layout); step++) {
      next = editLayout(layout, grid, cell.id, e.shiftKey ? { w: cell.w + dx, h: cell.h + dy } : { x: cell.x + dx, y: cell.y + dy * step })
      if (e.shiftKey || dx) break
    }
    if (!sameLayout(next, layout)) save(next, layout)
  }
  const agents = (snapshot?.agents ?? []).filter(a => a.lane !== null && a.lane !== State.Idle)
  const choicesOf = (type: WidgetType): MenuChoice[] => {
    const k = WIDGETS[type]
    if (!k.option) return []
    if (k.option.pick === 'session') return [...k.option.choices, ...agents.map(a => ({ id: a.id, name: a.title }))]
    return [...k.option.choices]
  }
  const chromeOf = (cell: Cell): Chrome => {
    const w = layout.widgets.find(x => x.id === cell.id) as Layout['widgets'][number]
    const k = WIDGETS[cell.type]
    const s = sizeFor(k, cols)
    const opens = OPENS[cell.type]
    return {
      w,
      kind: k,
      px: Math.round(cell.w * pitch - GAP_PX),
      rows: cell.h,
      editing,
      held: hold?.id === cell.id,
      size: `${cell.w} × ${cell.h}${cell.w === s.minW && cell.h === s.minH ? ' min' : ''}`,
      isSmallest: cell.w === s.minW || cell.h === s.minH,
      open: () => void go({ screen: opens.screen, tab: opens.tab }),
      openName: opens.name,
      choices: choicesOf(cell.type),
      setOption: id => save(setOption(layout, cell.id, id === defaultOption(k) ? '' : id), editing ? layout : undefined),
      drop: () => drop(cell.id),
      grab: drag(cell, 'move'),
      pull: drag(cell, 'size'),
      keys: keys(cell),
    }
  }
  const tall = heightPx(bottom + (editing ? EDIT_ROOM_ROWS : 0))
  return (
    <main class="hub" aria-label="Hub" ref={measure} data-grid={grid}>
      <HubHead
        counts={counts}
        editing={editing}
        canUndo={past.length > 0}
        edit={() => {
          setEditing(true)
          setPeek(null)
        }}
        done={() => {
          setEditing(false)
          setAdding(false)
          setPast([])
        }}
        undo={undo}
        reset={reset}
        adding={adding}
        setAdding={setAdding}
        add={add}
        layout={layout}
      />
      {failed && (
        <div class="banner hub-failed" role="alert">
          <span class="grow">Couldn’t save the layout: {failed.message}. What you see stays until you leave.</span>
          <button type="button" class="b b-line" onClick={failed.retry}>
            Try again
          </button>
        </div>
      )}
      <div class="hub-scroll">
        <div class={`hub-grid${editing ? ' editing' : ''}`} style={{ height: tall, ...(editing ? { backgroundImage: `repeating-linear-gradient(90deg, #1b1f1e 0 ${pitch - GAP_PX}px, transparent 0 ${pitch}px)` } : {}) }}>
          {cells.map(cell => {
            const chrome = chromeOf(cell)
            const View = VIEWS[cell.type]
            const isHeld = hold?.id === cell.id
            return (
              <div key={cell.id} class="hub-slot" style={{ left: cell.x * pitch, top: cell.y * ROW_PX, width: chrome.px, height: heightPx(cell.h), zIndex: isHeld ? 20 : 'auto', transition: editing && !isHeld ? 'left .14s, top .14s' : 'none' }}>
                <Guard name={chrome.kind.name} type={cell.type} chrome={chrome}>
                  <View chrome={chrome} peek={setPeek} peeked={peek} />
                </Guard>
              </div>
            )
          })}
        </div>
      </div>
      {peek && !editing && <PeekPanel peek={peek} set={setPeek} />}
      {notice && (
        <div class="hub-notice" role="status">
          <span>{notice.text}</span>
          <button
            type="button"
            class="link"
            onClick={() => {
              save(notice.back, editing ? layout : undefined)
              setNotice(null)
            }}
          >
            Undo
          </button>
        </div>
      )}
    </main>
  )
}

type Counts = ReturnType<typeof useNeedsCount>
type HeadProps = { counts: Counts; editing: boolean; canUndo: boolean; edit: () => void; done: () => void; undo: () => void; reset: () => void; adding: boolean; setAdding: (v: boolean) => void; add: (type: WidgetType) => void; layout: Layout | null }

function HubHead({ counts, editing, canUndo, edit, done, undo, reset, adding, setAdding, add, layout }: HeadProps) {
  return (
    <header class="hub-head">
      <div class="hub-counts">
        <span style={{ color: 'var(--peach)' }}>▲ {counts.needs} need you</span>
        <span style={{ color: 'var(--blue)' }}>✻ {counts.working} working</span>
        <span style={{ color: 'var(--red)' }}>✗ {counts.broken} broken</span>
        <span style={{ color: 'var(--rose)' }}>◉ {counts.watching} watching</span>
      </div>
      <span style={{ flex: 1 }} />
      {editing ? (
        <>
          {canUndo && (
            <button type="button" class="b hub-quiet" onClick={undo}>
              Undo
            </button>
          )}
          <button type="button" class="b hub-quiet" onClick={reset}>
            Reset
          </button>
          <button type="button" class="b b-line" aria-expanded={adding} onClick={() => setAdding(!adding)}>
            <Icon d={ICON.plus} size={13} width={2.2} />
            Add widget
          </button>
          <button type="button" class="b b-fill" onClick={done}>
            Done
          </button>
        </>
      ) : (
        <button type="button" class="icon-btn" aria-label="Edit layout" title="Edit layout" onClick={edit} disabled={!layout}>
          <Icon d={ICON.grid} size={16} width={1.7} />
        </button>
      )}
      {editing && adding && layout && <AddPanel layout={layout} add={add} />}
    </header>
  )
}

const GROUPS = Object.values(WidgetGroup)

function AddPanel({ layout, add }: { layout: Layout; add: (type: WidgetType) => void }) {
  const ready = Object.values(WIDGETS).filter(k => !k.waitsFor)
  return (
    <section class="hub-add" aria-label="Add a widget">
      {GROUPS.map(g => {
        const items = ready.filter(k => k.group === g)
        if (!items.length) return null
        return (
          <div key={g} class="hub-add-group">
            <h3 class="sub">{g}</h3>
            {items.map(k => {
              const n = layout.widgets.filter(w => w.type === k.type).length
              const off = !!k.isOne && n > 0
              return (
                <div key={k.type} class="hub-add-row">
                  <span class="grow">
                    <span style={{ display: 'block', fontWeight: 600 }}>
                      {k.name}
                      <span class="hw-m sub" style={{ fontWeight: 400, marginLeft: 7 }}>
                        {k.def.join(' × ')}
                      </span>
                    </span>
                    <span class="ellipsis sub" style={{ display: 'block', fontSize: 11.5 }}>
                      {k.say}
                    </span>
                  </span>
                  <button type="button" class="hw-k" disabled={off} aria-label={`Add ${k.name}`} onClick={() => add(k.type)}>
                    {off ? 'Added' : n ? 'Add another' : 'Add'}
                  </button>
                </div>
              )
            })}
          </div>
        )
      })}
    </section>
  )
}

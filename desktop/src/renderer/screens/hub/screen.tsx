import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { COLS, type Cell, type Change, Drag, GAP_PX, type Grid, type Layout, MAX_UNDO, MAX_WIDGETS, Pick, START, WIDGETS, WidgetGroup, type WidgetType, addWidget, cellsOf, defaultOption, defaultSpan, editLayout, gridOf, isArrow, kindOf, nudge, pitchPx, placeAll, removeWidget, sameLayout, setOption, setSpan, sizeFor } from '../../../../../backend/services/hub/layout.ts'
import { State, call, go, messageOf, say, useApi, useLive } from '../../api.ts'
import { Banner } from '../../parts.tsx'
import { type Look, STATE, Tone, needsYou } from '../../states.ts'
import { ICON, Icon } from '../../ui.tsx'
import { couldntRead } from '../../read-names.ts'
import { bottomOf, fill, isStacked, rowsIn, unitPx } from './fill.ts'
import { type Chrome, Guard, type MenuChoice, ShownKind, ShownState } from './frame.tsx'
import { PopPageButton } from '../popout.tsx'
import { PeekPanel } from './panel.tsx'
import type { Peek } from './peek.ts'
import { OPENS, VIEWS, useNeedsCount } from './widgets.tsx'

type HubView = Layout & { isDefault: boolean; isUnreadable: boolean }
type Failed = { message: string; retry: () => void }
type Hold = { id: string; how: Drag }
type Sent = { ok: boolean; message: string; saved?: Layout }

const EDIT_ROOM_ROWS = 6
const EDGE_PX = 10

const stripped = (v: HubView): Layout => ({ version: v.version, widgets: v.widgets })
const isInPanel = (e: Event): boolean => !!(e.target as Element).closest('.hub-peek')
const reasonOf = (err: unknown): string => (err instanceof Error ? err.message : String(err))

function useSize(): [(el: HTMLElement | null) => void, { width: number; height: number }] {
  const [size, setSize] = useState({ width: 0, height: 0 })
  const seen = useRef<{ el: HTMLElement | null; o: ResizeObserver | null }>({ el: null, o: null })
  const ref = useRef((el: HTMLElement | null) => {
    if (seen.current.el === el) return
    seen.current.o?.disconnect()
    seen.current = { el, o: null }
    if (!el) return
    const o = new ResizeObserver(([e]) => {
      const width = Math.floor(e?.contentRect.width ?? 0)
      const height = Math.floor(e?.contentRect.height ?? 0)
      setSize(was => (was.width === width && was.height === height ? was : { width, height }))
    })
    o.observe(el)
    seen.current.o = o
  }).current
  useEffect(() => () => seen.current.o?.disconnect(), [])
  return [ref, size]
}

export function Hub() {
  const read = useApi<HubView>('/v1/hub')
  const { snapshot } = useLive()
  const [layout, setLayout] = useState<Layout | null>(null)
  const [editing, setEditing] = useState(false)
  const [editRows, setEditRows] = useState(1)
  const [past, setPast] = useState<Layout[]>([])
  const [hold, setHold] = useState<Hold | null>(null)
  const [adding, setAdding] = useState(false)
  const [failed, setFailed] = useState<Failed | null>(null)
  const [peek, setPeek] = useState<Peek | null>(null)
  const [measure, { width: inner, height: viewPx }] = useSize()
  const seen = useRef('')
  const dragging = useRef(false)
  const pending = useRef(0)
  const isFailed = useRef(false)
  const mounted = useRef(true)
  const queue = useRef<Promise<unknown>>(Promise.resolve())
  const latest = useRef(0)
  const isPressInPanel = useRef(false)
  const putBack = useRef<(back: Layout) => void>(() => {})

  useEffect(
    () => () => {
      mounted.current = false
    },
    [],
  )

  useEffect(() => {
    if (!read.data || dragging.current || pending.current || isFailed.current) return
    const got = stripped(read.data)
    const text = JSON.stringify(got)
    if (text === seen.current) return
    seen.current = text
    setLayout(got)
  }, [read.data])

  const grid: Grid = gridOf(inner + EDGE_PX * 2)
  const cols = COLS[grid]
  const pitch = pitchPx(inner, cols)
  const counts = useNeedsCount()
  const stacked = isStacked(inner)
  const filled = (l: Layout): Layout => (stacked ? l : placeAll(l, grid, fill(cellsOf(l, grid), cols)))

  useLayoutEffect(() => {
    if (!editing || !inner || !layout || dragging.current) return
    const next = filled(layout)
    setLayout(next)
    setEditRows(bottomOf(cellsOf(next, grid)))
  }, [editing, grid, stacked])

  const fail = (message: string, retry: () => void) => {
    isFailed.current = true
    if (mounted.current) setFailed({ message, retry })
    else say({ isOk: false, message: `Couldn’t save the Hub layout: ${message}` })
  }

  const send = (run: () => Promise<Sent>, retry: () => void) => {
    const n = ++latest.current
    pending.current++
    queue.current = queue.current
      .then(run)
      .then(
        r => {
          if (n !== latest.current) return
          if (!r.ok) return fail(r.message, retry)
          isFailed.current = false
          if (!mounted.current) return
          setFailed(null)
          if (r.saved && !dragging.current) {
            const text = JSON.stringify(r.saved)
            if (text !== seen.current) {
              seen.current = text
              setLayout(r.saved)
            }
          }
        },
        (err: unknown) => {
          if (n === latest.current) fail(reasonOf(err), retry)
        },
      )
      .finally(() => {
        pending.current--
      })
  }

  const save = (next: Layout, before?: Layout) => {
    if (before) setPast(p => [...p, before].slice(-MAX_UNDO))
    setLayout(next)
    seen.current = JSON.stringify(next)
    const put = async (): Promise<Sent> => {
      const r = await call<HubView>('PUT', '/v1/hub', next)
      return r.status === 200 ? { ok: true, message: '', saved: stripped(r.body) } : { ok: false, message: messageOf(r).message }
    }
    send(put, () => save(next))
  }

  const clear = () => {
    setLayout(filled(START))
    seen.current = JSON.stringify(START)
    const del = async (): Promise<Sent> => {
      const r = await call('DELETE', '/v1/hub')
      return r.status === 204 ? { ok: true, message: '' } : { ok: false, message: messageOf(r).message }
    }
    send(del, clear)
  }
  const reset = () => {
    if (!layout) return
    setPast(p => [...p, layout].slice(-MAX_UNDO))
    clear()
  }

  if (!layout || !inner) {
    return (
      <main class="hub" aria-label="Hub">
        <HubHead counts={counts} editing={false} canUndo={false} edit={() => {}} done={() => {}} undo={() => {}} reset={() => {}} adding={false} setAdding={() => {}} add={() => {}} layout={null} />
        <div class="hub-scroll" ref={measure}>
          {read.error && !layout && <ShownState shown={{ kind: ShownKind.Error, text: `${couldntRead('the Hub layout', read.error)} Nothing is shown or saved until it can be read.`, act: { name: 'Try again', run: read.reload } }} />}
        </div>
      </main>
    )
  }

  const placed = cellsOf(layout, grid)
  const cells = editing ? placed : fill(placed, cols, stacked)
  const bottom = bottomOf(cells)
  const unit = unitPx(viewPx, editing ? editRows : bottom, stacked && !editing)
  const edge = (row: number): number => Math.floor(row * unit)
  const tallPx = (c: Cell): number => edge(c.y + c.h) - edge(c.y) - GAP_PX
  const undo = () => {
    const prev = past[past.length - 1]
    if (!prev) return
    setPast(past.slice(0, -1))
    save(prev)
  }
  putBack.current = back => save(back, editing ? layout : undefined)
  const drop = (id: string) => {
    const w = layout.widgets.find(x => x.id === id)
    const k = w && kindOf(w.type)
    save(removeWidget(layout, id), editing ? layout : undefined)
    say({ isOk: true, message: `${k?.name ?? 'Widget'} removed`, action: { name: 'Undo', run: () => putBack.current(layout) } })
    setPeek(null)
  }
  const add = (type: WidgetType) => {
    const next = addWidget(layout, type)
    save(next, layout)
    setAdding(false)
  }
  const drag = (cell: Cell, how: Drag) => (e: PointerEvent) => {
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
      const dy = Math.round((ev.clientY - y0) / unit)
      const change: Change = how === Drag.Move ? { x: cell.x + dx, y: cell.y + dy } : { w: cell.w + dx, h: cell.h + dy }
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
    if (!isArrow(e.key)) return
    e.preventDefault()
    const next = nudge(layout, grid, cell.id, e.key, e.shiftKey)
    if (!sameLayout(next, layout)) save(next, layout)
  }
  const agents = (snapshot?.agents ?? []).filter(a => a.lane !== null && a.lane !== State.Idle)
  const choicesOf = (type: WidgetType): MenuChoice[] => {
    const k = WIDGETS[type]
    if (!k.option) return []
    if (k.option.pick === Pick.Session) return [...k.option.choices, ...agents.map(a => ({ id: a.id, name: a.title }))]
    return [...k.option.choices]
  }
  const chromeOf = (cell: Cell): Chrome | null => {
    const w = layout.widgets.find(x => x.id === cell.id)
    if (!w) return null
    const k = WIDGETS[cell.type]
    const s = sizeFor(k, cols)
    const opens = OPENS[cell.type]
    return {
      w,
      kind: k,
      px: Math.round(cell.w * pitch - GAP_PX),
      rows: rowsIn(tallPx(cell)),
      editing,
      held: hold?.id === cell.id,
      size: `${cell.w} × ${cell.h}${cell.w === s.minW && cell.h === s.minH ? ' min' : ''}`,
      isSmallest: cell.w === s.minW || cell.h === s.minH,
      open: () => void go({ screen: opens.screen, tab: opens.tab }),
      openName: cell.type === 'terminal' ? 'Go to session' : `Open ${opens.name}`,
      choices: choicesOf(cell.type),
      setOption: id => save(setOption(layout, cell.id, id === defaultOption(k) ? '' : id), editing ? layout : undefined),
      setSpan: id => save(setSpan(layout, cell.id, id === defaultSpan(k) ? '' : id), editing ? layout : undefined),
      drop: () => drop(cell.id),
      grab: drag(cell, Drag.Move),
      pull: drag(cell, Drag.Size),
      keys: keys(cell),
    }
  }
  const tall = edge(bottom + (editing ? EDIT_ROOM_ROWS : 0)) - GAP_PX
  return (
    <main
      class="hub"
      aria-label="Hub"
      data-grid={grid}
      onPointerDownCapture={e => {
        isPressInPanel.current = isInPanel(e)
      }}
      onClickCapture={e => {
        if (!isPressInPanel.current && !isInPanel(e)) setPeek(null)
      }}
    >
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
        <Banner tone={Tone.Danger} role="alert">
          <span class="grow">Couldn’t save the layout: {failed.message}. What you see stays until you leave.</span>
          <button type="button" class="b b-line" onClick={failed.retry}>
            Try again
          </button>
        </Banner>
      )}
      {read.data?.isUnreadable && (
        <Banner tone={Tone.Warn} role="alert">
          Your saved layout couldn’t be read, so this is the starting one. Your next change or Reset keeps the old file beside it, named hub.json.broken and the time.
        </Banner>
      )}
      <div class="hub-scroll" ref={measure}>
        <div class="hub-grid" style={{ height: tall, ...(editing ? { backgroundImage: `repeating-linear-gradient(90deg, var(--hover) 0 ${pitch - GAP_PX}px, transparent 0 ${pitch}px)` } : {}) }}>
          {cells.map(cell => {
            const chrome = chromeOf(cell)
            if (!chrome) return null
            const View = VIEWS[cell.type]
            const isHeld = hold?.id === cell.id
            return (
              <div key={cell.id} class={`hub-slot${isHeld ? ' held' : ''}`} style={{ left: cell.x * pitch, top: edge(cell.y), width: chrome.px, height: tallPx(cell), transition: editing && !isHeld ? 'left .14s, top .14s' : 'none' }}>
                <Guard chrome={chrome}>
                  <View chrome={chrome} peek={setPeek} peeked={peek} />
                </Guard>
              </div>
            )
          })}
        </div>
      </div>
      {peek && !editing && <PeekPanel peek={peek} set={setPeek} />}
    </main>
  )
}

type Counts = ReturnType<typeof useNeedsCount>
type HeadProps = { counts: Counts; editing: boolean; canUndo: boolean; edit: () => void; done: () => void; undo: () => void; reset: () => void; adding: boolean; setAdding: (v: boolean) => void; add: (type: WidgetType) => void; layout: Layout | null }

const Tally = ({ look, n, words = `${n} ${look.name.toLowerCase()}` }: { look: Look; n?: number | string; words?: string }) => (
  <span class="in-tone" data-tone={look.tone}>
    {look.glyph} {words}
  </span>
)

function HubHead({ counts, editing, canUndo, edit, done, undo, reset, adding, setAdding, add, layout }: HeadProps) {
  return (
    <header class="hub-head">
      <div class="hub-counts">
        <Tally look={STATE.needs} words={typeof counts.needs === 'number' ? needsYou(counts.needs) : `${counts.needs} need you`} />
        <Tally look={STATE.working} n={counts.working} />
        <Tally look={STATE.failed} n={counts.failed} />
        <Tally look={STATE.watching} n={counts.watching} />
      </div>
      <span class="grow" />
      {editing ? (
        <>
          {canUndo && (
            <button type="button" class="b b-quiet" onClick={undo}>
              Undo
            </button>
          )}
          <button type="button" class="b b-quiet" onClick={reset}>
            Reset
          </button>
          <button type="button" class="b b-line" aria-expanded={adding} onClick={() => setAdding(!adding)}>
            <Icon d={ICON.plus} size={14} width={2} />
            Add a widget
          </button>
          <button type="button" class="b b-fill" onClick={done}>
            Done
          </button>
        </>
      ) : (
        <button type="button" class="icon-btn" aria-label="Edit layout" title="Edit layout" onClick={edit} disabled={!layout}>
          <Icon d={ICON.grid} size={14} width={2} />
        </button>
      )}
      {!editing && <PopPageButton page="hub" />}
      {editing && adding && layout && <AddPanel layout={layout} add={add} />}
    </header>
  )
}

const GROUPS = Object.values(WidgetGroup)

function AddPanel({ layout, add }: { layout: Layout; add: (type: WidgetType) => void }) {
  const ready = Object.values(WIDGETS).filter(k => !k.waitsFor)
  const isFull = layout.widgets.length >= MAX_WIDGETS
  return (
    <section class="menu hub-add" aria-label="Add a widget">
      {isFull && <p class="sub hub-full">The Hub holds {MAX_WIDGETS} widgets. Remove one to add another.</p>}
      {GROUPS.map(g => {
        const items = ready.filter(k => k.group === g)
        if (!items.length) return null
        return (
          <div key={g} class="hub-add-group">
            <h3 class="cap">{g}</h3>
            {items.map(k => {
              const n = layout.widgets.filter(w => w.type === k.type).length
              const isAdded = !!k.isOne && n > 0
              return (
                <div key={k.type} class="hub-add-row">
                  <span class="grow">
                    <span class="hub-add-name">
                      <b>{k.name}</b> <span class="mono sub">{k.def.join(' × ')}</span>
                    </span>
                    <span class="hub-add-say ellipsis sub">{k.say}</span>
                  </span>
                  <button type="button" class="b b-accent b-small" disabled={isFull || isAdded} aria-label={`Add ${k.name}`} onClick={() => add(k.type)}>
                    {isAdded ? 'Added' : n ? 'Add another' : 'Add'}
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

import { Component, type ComponentChildren } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import { type Widget, type WidgetKind, defaultOption, listRows } from '../../../../../backend/services/hub/layout.ts'
import { D, ago, useApi } from '../../api.ts'
import { ICON, Icon } from '../../ui.tsx'

export type Hot = { text: string; color: string }
export const ShownKind = { Loading: 'loading', Empty: 'empty', Error: 'error', Setup: 'setup', Gone: 'gone', Waits: 'waits' } as const
export type ShownKind = (typeof ShownKind)[keyof typeof ShownKind]
export type Shown = { kind: typeof ShownKind.Loading } | { kind: Exclude<ShownKind, typeof ShownKind.Loading>; text: string; act?: { name: string; run: () => void } }
export type MenuChoice = { id: string; name: string }
export type MenuAct = { name: string; run: () => void }

export type Chrome = {
  w: Widget
  kind: WidgetKind
  px: number
  rows: number
  editing: boolean
  held: boolean
  size: string
  isSmallest: boolean
  isBare?: boolean
  open: () => void
  openName: string
  choices: readonly MenuChoice[]
  setOption: (id: string) => void
  setSpan: (id: string) => void
  drop: () => void
  grab: (e: PointerEvent) => void
  pull: (e: PointerEvent) => void
  keys: (e: KeyboardEvent) => void
}

export function Frame({ chrome: c, count, hot, shown, sub, acts = [], isLive = false, children }: { chrome: Chrome; count?: number | string; hot?: Hot | null; shown?: Shown | null; sub?: string; acts?: readonly MenuAct[]; isLive?: boolean; children?: ComponentChildren }) {
  const [menu, setMenu] = useState(false)
  const me = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!menu) return
    const away = (e: PointerEvent) => {
      if (!me.current?.contains(e.target as Node)) setMenu(false)
    }
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setMenu(false)
    window.addEventListener('pointerdown', away, true)
    window.addEventListener('keydown', esc)
    return () => {
      window.removeEventListener('pointerdown', away, true)
      window.removeEventListener('keydown', esc)
    }
  }, [menu])
  const option = c.w.option ?? defaultOption(c.kind)
  const optNow = sub ?? (c.kind.option && option !== defaultOption(c.kind) ? (c.choices.find(x => x.id === option)?.name ?? '') : '')
  const bare = c.isBare && !c.editing
  const stop = (e: Event) => e.stopPropagation()
  return (
    <div ref={me} class={`hw${c.editing ? ' editing' : ''}${c.held ? ' held' : ''}${menu ? ' menu-open' : ''}${bare ? ' bare' : ''}`} data-widget={c.w.type} data-widget-id={c.w.id} style={{ width: c.px, height: '100%' }}>
      <section aria-label={c.kind.name} class="hw-box">
        <header class="hw-head" onPointerDown={c.editing ? c.grab : undefined} style={{ cursor: c.editing ? 'grab' : 'default', touchAction: c.editing ? 'none' : 'auto', paddingRight: c.editing ? 4 : 9 }}>
          {c.editing && (
            <button type="button" class="hw-grip" aria-label={`Move ${c.kind.name} with the arrow keys, resize it with Shift and the arrow keys`} onKeyDown={c.keys}>
              <Icon d={ICON.grip} size={14} width={2.6} />
            </button>
          )}
          {!bare && (
            <h2 class="ellipsis" style={{ flexShrink: 0 }}>
              <button type="button" class="link" onClick={c.open} onPointerDown={stop}>
                {c.kind.name}
              </button>
            </h2>
          )}
          {!bare && count !== undefined && count !== '' && <span class="hw-m sub">{count}</span>}
          {!bare && optNow && (
            <span class="ellipsis sub" style={{ fontSize: 'var(--text-xs)' }}>
              {optNow}
            </span>
          )}
          <span style={{ flex: 1 }} />
          {c.editing && (
            <span class="hw-m" style={{ color: c.isSmallest ? 'var(--warn)' : 'var(--sub)', whiteSpace: 'nowrap' }}>
              {c.size}
            </span>
          )}
          {!c.editing && hot?.text && (
            <span class="ellipsis" style={{ fontSize: 'var(--text-xs)', color: hot.color }}>
              {hot.text}
            </span>
          )}
          <button type="button" class="hw-ib hw-dots" aria-label={`${c.kind.name} options`} aria-expanded={menu} onClick={() => setMenu(m => !m)} onPointerDown={stop}>
            <Icon d={ICON.more} size={14} width={2.6} />
          </button>
          {c.editing && (
            <button type="button" class="hw-ib" aria-label={`Remove ${c.kind.name}`} onClick={c.drop} onPointerDown={stop}>
              <Icon d={ICON.close} size={12} width={2.2} />
            </button>
          )}
        </header>
        <div class={`hw-body${isLive ? ' live' : ''}`} inert={c.editing && !isLive}>{shown ? <ShownState shown={shown} /> : children}</div>
      </section>
      {menu && (
        <div class="hw-menu" data-menu="1" role="menu">
          {c.kind.option && c.choices.length > 0 && (
            <>
              <div class="sub" style={{ padding: '5px 8px 3px', fontSize: 'var(--text-xs)' }}>
                {c.kind.option.name}
              </div>
              {c.choices.map(o => (
                <button
                  type="button"
                  key={o.id}
                  role="menuitemradio"
                  aria-checked={o.id === option}
                  class="hw-mi"
                  onClick={() => {
                    setMenu(false)
                    c.setOption(o.id)
                  }}
                >
                  <span style={{ width: 12, color: 'var(--accent)' }}>{o.id === option ? '✓' : ''}</span>
                  <span class="ellipsis">{o.name}</span>
                </button>
              ))}
              <div class="hw-rule" />
            </>
          )}
          {acts.map(a => (
            <button
              type="button"
              key={a.name}
              role="menuitem"
              class="hw-mi"
              onClick={() => {
                setMenu(false)
                a.run()
              }}
            >
              {a.name}
            </button>
          ))}
          <button
            type="button"
            role="menuitem"
            class="hw-mi"
            onClick={() => {
              setMenu(false)
              c.open()
            }}
          >
            Open {c.openName}
          </button>
          <button
            type="button"
            role="menuitem"
            class="hw-mi"
            onClick={() => {
              setMenu(false)
              c.drop()
            }}
          >
            Remove from Hub
          </button>
        </div>
      )}
      {c.editing && (
        <span aria-hidden="true" class="hw-pull" onPointerDown={c.pull}>
          <Icon d={ICON.resize} size={12} width={2.4} />
        </span>
      )}
    </div>
  )
}

function ShownState({ shown }: { shown: Shown }) {
  if (shown.kind === ShownKind.Loading)
    return (
      <div role="status" aria-label="Loading" class="hw-loading">
        <span style={{ width: '82%' }} />
        <span style={{ width: '64%' }} />
        <span style={{ width: '74%' }} />
      </div>
    )
  return (
    <div class="hw-msg" data-shown={shown.kind}>
      <span class="sub">{shown.text}</span>
      {shown.act && (
        <button type="button" class="b b-line" style={{ height: 26 }} onClick={shown.act.run}>
          {shown.act.name}
        </button>
      )}
    </div>
  )
}

export type Col<T> = { key: string; width: string; from?: number; to?: number; cell: (x: T) => ComponentChildren }

export function List<T>({ px, rows, items, cols, keyOf, label, open, isHot, isOn }: { px: number; rows: number; items: readonly T[]; cols: readonly Col<T>[]; keyOf: (x: T) => string; label: (x: T) => string; open?: (x: T) => void; isHot?: (x: T) => boolean; isOn?: (x: T) => boolean }) {
  const shown = cols.filter(c => px >= (c.from ?? 0) && px < (c.to ?? Number.POSITIVE_INFINITY))
  const template = shown.map(c => c.width).join(' ')
  return (
    <ul class="hw-list" style={{ maxHeight: listRows(rows) * 26 }}>
      {items.map(x => (
        <li key={keyOf(x)} class={`hw-r${isOn?.(x) ? ' on' : isHot?.(x) ? ' hot' : ''}`} style={{ gridTemplateColumns: template }}>
          {open && <button type="button" class="hw-hit" aria-label={`Open ${label(x)}`} onClick={() => open(x)} />}
          {shown.map(c => (
            <span key={c.key} class="hw-cell" data-col={c.key}>
              {c.cell(x)}
            </span>
          ))}
        </li>
      ))}
    </ul>
  )
}

export const short = (ms: number | null | undefined): string => ago(ms).split(' ')[0] ?? ''

export type Read<T> = { data: T | null; error: string | null; notApplicable: string | null; isLoading: boolean; reload: () => void; okAt: number }
const RETRY_MS = 30_000

export function useRead<T>(path: string | null, deps: unknown[] = []): Read<T> {
  const r = useApi<T>(path, deps)
  const okAt = useRef(0)
  useEffect(() => {
    if (r.data && !r.error) okAt.current = Date.now()
  }, [r.data, r.error])
  useEffect(() => {
    if (!r.error) return
    const id = setTimeout(r.reload, RETRY_MS)
    return () => clearTimeout(id)
  }, [r.error])
  return { ...r, okAt: okAt.current }
}

export function readShown<T>(r: Read<T>): Shown | null {
  if (r.data) return null
  if (r.error) return { kind: ShownKind.Error, text: `Couldn’t read this: ${r.error}. Trying again in ${RETRY_MS / 1000} s.`, act: { name: 'Try now', run: r.reload } }
  if (r.notApplicable) return { kind: ShownKind.Setup, text: r.notApplicable }
  return { kind: ShownKind.Loading }
}

export const staleHot = <T,>(r: Read<T>): Hot | null => (r.error && r.data ? { text: `from ${ago(r.okAt || Date.now())} ago`, color: 'var(--caution)' } : null)

export const empty = (text: string): Shown => ({ kind: ShownKind.Empty, text })

type GuardProps = { chrome: Chrome; children: ComponentChildren }
export class Guard extends Component<GuardProps, { why: string; n: number }> {
  override state = { why: '', n: 0 }
  override componentDidCatch(err: unknown): void {
    const e = err instanceof Error ? err : new Error(String(err))
    this.setState({ why: e.message || 'unknown error' })
    D().hub.widgetFailed(this.props.chrome.w.type, this.props.chrome.w.id, e.message, e.stack ?? '')
  }
  override render() {
    if (!this.state.why) return <WidgetKey n={this.state.n}>{this.props.children}</WidgetKey>
    return <Frame chrome={this.props.chrome} shown={{ kind: ShownKind.Error, text: `This widget stopped: ${this.state.why}`, act: { name: 'Reload', run: () => this.setState(s => ({ why: '', n: s.n + 1 })) } }} />
  }
}

function WidgetKey({ n, children }: { n: number; children: ComponentChildren }) {
  return <div key={n} style={{ display: 'contents' }}>{children}</div>
}

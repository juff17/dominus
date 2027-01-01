import { Component, type ComponentChildren, type VNode } from 'preact'
import { memo } from 'preact/compat'
import { useEffect, useRef, useState } from 'preact/hooks'
import { type Widget, type WidgetKind, defaultOption, listRows } from '../../../../../backend/services/workspace/hub/layout.ts'
import { D, type useApi } from '../../api.ts'
import { Ages, Ink, Pill } from '../../parts.tsx'
import { useSameList } from '../../samelist.ts'
import { useSteady } from '../../effects.ts'
import { Tone } from '../../states.ts'
import { ICON, Icon } from '../../icons.tsx'
import { Empty } from '../../ui.tsx'
import { couldntRead } from '../../read-names.ts'
import { onceSeen } from '../../sight.ts'
import { Button, IconButton } from '../../button.tsx'

export type Hot = { text: ComponentChildren; tone: Tone }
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

export function Frame({ chrome: c, count, hot, shown, sub, acts = [], isLive = false, children }: { chrome: Chrome; count?: number; hot?: Hot | null; shown?: Shown | null; sub?: string; acts?: readonly MenuAct[]; isLive?: boolean; children?: ComponentChildren }) {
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
        <header class="hw-head" onPointerDown={c.editing ? c.grab : undefined}>
          {c.editing && (
            <button type="button" class="hw-grip" aria-label={`Move ${c.kind.name} with the arrow keys, resize it with Shift and the arrow keys`} onKeyDown={c.keys}>
              <Icon d={ICON.grip} size={14} width={2.6} />
            </button>
          )}
          {!bare && (
            <h2 class="ellipsis">
              <button type="button" class="link" onClick={c.open} onPointerDown={stop}>
                {c.kind.name}
              </button>
            </h2>
          )}
          {!bare && count !== undefined && <Pill>{count}</Pill>}
          {!bare && optNow && <span class="ellipsis sub hw-aside">{optNow}</span>}
          <span class="grow" />
          {c.editing && (
            <Ink class="mono hw-size" tone={c.isSmallest ? Tone.Warn : Tone.Quiet}>
              {c.size}
            </Ink>
          )}
          {!c.editing && hot?.text && (
            <Ink class="ellipsis hw-aside" tone={hot.tone}>
              {hot.text}
            </Ink>
          )}
          <IconButton icon={ICON.more} isSmall class="hw-dots" label={`${c.kind.name} options`} aria-expanded={menu} onClick={() => setMenu(m => !m)} onPointerDown={stop} />
          {c.editing && (
            <IconButton icon={ICON.close} isSmall isStop label={`Remove ${c.kind.name}`} onClick={c.drop} onPointerDown={stop} />
          )}
        </header>
        <div class={`hw-body${isLive ? ' live' : ''}`} inert={c.editing && !isLive}>{shown ? <ShownState shown={shown} /> : children}</div>
      </section>
      {menu && (
        <div class="menu" data-menu="1" role="menu">
          {c.kind.option && c.choices.length > 0 && (
            <>
              <div class="cap">{c.kind.option.name}</div>
              {c.choices.map(o => (
                <button
                  type="button"
                  key={o.id}
                  role="menuitemradio"
                  aria-checked={o.id === option}
                  class="menu-opt thin"
                  onClick={() => {
                    setMenu(false)
                    c.setOption(o.id)
                  }}
                >
                  <span class="ellipsis">{o.name}</span>
                </button>
              ))}
              <div class="rule" />
            </>
          )}
          {acts.map(a => (
            <button
              type="button"
              key={a.name}
              role="menuitem"
              class="menu-opt thin"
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
            class="menu-opt thin"
            onClick={() => {
              setMenu(false)
              c.open()
            }}
          >
            {c.openName}
          </button>
          <button
            type="button"
            role="menuitem"
            class="menu-opt thin"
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

export function ShownState({ shown }: { shown: Shown }) {
  if (shown.kind === ShownKind.Loading)
    return (
      <div role="status" aria-label="Loading" class="hw-loading">
        <span />
        <span />
        <span />
      </div>
    )
  return (
    <div class="hw-msg" data-shown={shown.kind}>
      <Empty>{shown.kind === ShownKind.Error ? <span class="in-tone" data-tone={Tone.Danger}>{shown.text}</span> : shown.text}</Empty>
      {shown.act && (
        <Button onClick={shown.act.run}>
          {shown.act.name}
        </Button>
      )}
    </div>
  )
}

export type Col<T, With = undefined> = { key: string; width: string; from?: number; to?: number; isEnd?: boolean; cell: (x: T, also: With) => ComponentChildren }

type LineProps<T, With> = { x: T; also: With; px: number; template: string; cols: readonly Col<T, With>[]; isOn: boolean; name: string; open?: (x: T) => void }
const shownAt = <T, With>(px: number, cols: readonly Col<T, With>[]) => cols.filter(c => px >= (c.from ?? 0) && px < (c.to ?? Number.POSITIVE_INFINITY))

const Line = memo(<T, With>({ x, also, px, template, cols, isOn, name, open }: LineProps<T, With>) => (
  <li class={`hw-r${isOn ? ' sel' : ''}`} style={{ gridTemplateColumns: template }}>
    {open && <button type="button" class="hw-hit" aria-label={`Open ${name}`} onClick={() => open(x)} />}
    {shownAt(px, cols).map(c => (
      <span key={c.key} class={`hw-cell${c.isEnd ? ' end' : ''}`} data-col={c.key}>
        {c.cell(x, also)}
      </span>
    ))}
  </li>
)) as <T, With>(p: LineProps<T, With> & { key: string }) => VNode

type ListProps<T, With> = { px: number; rows: number; items: readonly T[]; cols: readonly Col<T, With>[]; keyOf: (x: T) => string; label: (x: T) => string; open?: (x: T) => void; isOn?: (x: T) => boolean; also?: (x: T) => With }
export function List<T, With = undefined>({ px, rows, items, cols, keyOf, label, open, isOn, also }: ListProps<T, With>) {
  const same = useSameList(items, keyOf)
  const goTo = useSteady((x: T) => open?.(x))
  const template = shownAt(px, cols)
    .map(c => c.width)
    .join(' ')
  return (
    <ul class="hw-list" style={{ maxHeight: listRows(rows) * 26 }}>
      {same.map(x => (
        <Line key={keyOf(x)} x={x} also={also?.(x) as With} px={px} template={template} cols={cols} isOn={isOn?.(x) ?? false} name={label(x)} open={open && goTo} />
      ))}
    </ul>
  )
}

export const short = (at: number | null | undefined): VNode => <Ages say={ago => ago(at).split(' ')[0] ?? ''} />

type Found<T> = ReturnType<typeof useApi<T>>
export type Read<T> = Found<T>
const RETRY_MS = 30_000

export function useRead<T>(r: Found<T>): Read<T> {
  useEffect(() => {
    if (!r.error || r.isLoading) return
    const id = setTimeout(() => onceSeen(r.reload), RETRY_MS)
    return () => clearTimeout(id)
  }, [r.error, r.isLoading])
  return r
}

export function readShown<T>(r: Read<T>, what: string): Shown | null {
  if (r.data) return null
  if (r.error) return { kind: ShownKind.Error, text: `${couldntRead(what, r.error)}. Trying again in ${RETRY_MS / 1000} s.`, act: { name: 'Try again', run: r.reload } }
  if (r.notApplicable) return { kind: ShownKind.Setup, text: r.notApplicable }
  return { kind: ShownKind.Loading }
}

export const staleHot = <T,>(r: Read<T>): Hot | null => (r.error && r.data ? { text: <Ages say={ago => `from ${ago(r.heardAt || Date.now())} ago`} />, tone: Tone.Warn } : null)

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
    return <Frame chrome={this.props.chrome} shown={{ kind: ShownKind.Error, text: `This widget stopped: ${this.state.why}`, act: { name: 'Try again', run: () => this.setState(s => ({ why: '', n: s.n + 1 })) } }} />
  }
}

function WidgetKey({ n, children }: { n: number; children: ComponentChildren }) {
  return <div key={n} class="unboxed">{children}</div>
}

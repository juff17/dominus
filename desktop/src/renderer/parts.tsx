import { type ComponentChildren, Fragment, type HTMLAttributes } from 'preact'
import { useRef } from 'preact/hooks'
import type { Going } from './ahead.ts'
import { type AgoOf, useAges } from './api.ts'
import { useDom } from './effects.ts'
import { countOf } from './fold.ts'
import { tabStep } from './tabstep.ts'
import { Glyph, ICON } from './icons.tsx'
import { type Mark, isMark, splitMarks } from './marks.ts'
import { Scrim, autoFocus } from './ui.tsx'
import { type Look, STATE, type Tone, colorOf } from './states.ts'
import { Button, IconButton, type Native, classes } from './button.tsx'

export const CloseButton = ({ label = 'Close', title, onClick, isSmall, isFocused }: { label?: string; title?: string; onClick: () => void; isSmall?: boolean; isFocused?: boolean }) => (
  <IconButton icon={ICON.close} label={label} title={title} isSmall={isSmall} ref={isFocused ? autoFocus : undefined} onClick={onClick} />
)

export const RemoveButton = ({ label, title, onClick, isSmall, disabled }: { label: string; title?: string; onClick: () => void; isSmall?: boolean; disabled?: boolean }) => (
  <IconButton icon={ICON.close} label={label} title={title} isSmall={isSmall} isStop disabled={disabled} onClick={onClick} />
)

export const Light = ({ words, code }: { words: string; code?: string }) => (
  <span class="light" aria-hidden="true">
    <span>
      <span data-words={words} />
      {code && <span class="mono chat-doing" data-words={code} />}
    </span>
  </span>
)

export const Ages = ({ say }: { say: (ago: AgoOf) => string }) => <>{useAges(say)}</>
export const Ago = ({ at }: { at: number | undefined | null }) => <Ages say={ago => ago(at)} />

type ShimmerProps = { children: string; class?: string; isOn?: boolean }
export const Shimmer = ({ children, class: also = '', isOn = true }: ShimmerProps) => (
  <span class={`ellipsis${isOn ? ' shimmer' : ''}${also && ` ${also}`}`}>
    {children}
    {isOn && <Light words={children} />}
  </span>
)

export const StateWords = ({ mark, class: also, children }: { mark: Mark | undefined; class?: string; children: string }) => <Shimmer class={also} isOn={mark === STATE.working.glyph}>{children}</Shimmer>

export const MarkedState = ({ children }: { children: string }) => <>{splitMarks(children).map((s, i, all) => (isMark(s) ? <Glyph key={i} mark={s} isLead /> : all[i - 1] === STATE.working.glyph ? <Shimmer key={i} class="flows">{s}</Shimmer> : <Fragment key={i}>{s}</Fragment>))}</>

type BadgeProps = { look?: Pick<Look, 'glyph' | 'tone' | 'name'>; tone?: Tone; mark?: Mark; isSmall?: boolean; isStill?: boolean; title?: string; children?: ComponentChildren }
export const Badge = ({ look, tone = look?.tone, mark = look?.glyph, isSmall, isStill, title, children = look?.name }: BadgeProps) => (
  <span class={`badge${isSmall ? ' small' : ''}${isStill ? ' still' : ''}`} data-tone={tone} title={title}>
    {mark && <Glyph mark={mark} size={13} />}
    {typeof children === 'string' ? <StateWords mark={mark}>{children}</StateWords> : <span class="ellipsis">{children}</span>}
  </span>
)

export const Pill = ({ tone, title, children }: { tone?: Tone; title?: string; children: ComponentChildren }) => (
  <span class="pill" data-tone={tone} title={title}>
    {typeof children === 'number' ? countOf(children) : children}
  </span>
)

export const Tag = ({ title, children }: { title?: string; children: ComponentChildren }) => (
  <span class="tag" title={title}>
    {children}
  </span>
)

type InkProps = Omit<HTMLAttributes<HTMLElement>, 'style'> & { tone?: Tone; color?: string; as?: 'span' | 'b' | 'td' | 'dd' }
export function Ink({ tone, color, as = 'span', ...rest }: InkProps) {
  const Text = as as 'span'
  return <Text {...rest} style={{ color: tone ? colorOf(tone) : color }} />
}

export const Dot = ({ tone, color, size = 7, title }: { tone?: Tone; color?: string; size?: 7 | 8; title?: string }) => <Ink class={`dot${size} inked`} title={title} tone={tone} color={color} />

export const Chip = ({ color, title, children }: { color: string | undefined; title?: string; children: ComponentChildren }) => (
  <Ink class="chip-hue" color={color} title={title}>
    <span class="ellipsis">{children}</span>
  </Ink>
)

type TabItem<T extends string> = { id: T; name: string; count?: number; isExact?: boolean; tone?: Tone; title?: string; isOff?: boolean; going?: Going }
type TabsProps<T extends string> = { label: string; at: T; tabs: readonly TabItem<T>[]; onPick: (id: T) => void; onClose?: (id: T) => void; class?: string }
const TabName = ({ name }: { name: string }) => {
  const [, word, number] = /^(.+) (\d+)$/.exec(name) ?? [name, name]
  return (
    <>
      <span class="ellipsis">{word}</span> {number && <span>{number}</span>}
    </>
  )
}

let focusLeft = ''
export function Tabs<T extends string>({ label, at, tabs, onPick, onClose, class: more }: TabsProps<T>) {
  const bar = useRef<HTMLDivElement>(null)
  useDom(
    bar,
    el => {
      if (focusLeft === label) el.querySelector<HTMLElement>('[aria-selected=true]')?.focus()
      return () => {
        if (!el.contains(document.activeElement)) return
        focusLeft = label
        queueMicrotask(() => {
          focusLeft = ''
        })
      }
    },
    [label],
  )
  const open = tabs.filter(t => !t.isOff)
  const entry = (open.find(t => t.id === at) ?? open[0])?.id
  const move = (e: KeyboardEvent) => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return
    const stops = [...(bar.current?.querySelectorAll<HTMLElement>('[role=tab]:not(:disabled)') ?? [])]
    const here = document.activeElement?.closest('.tab-box')?.querySelector('[role=tab]') ?? document.activeElement
    const to = tabStep(e.key, stops.indexOf(here as HTMLElement), stops.length)
    if (to === null) return
    e.preventDefault()
    stops[to]?.focus()
  }
  const close = (id: T) => {
    if (bar.current?.contains(document.activeElement)) bar.current.querySelector<HTMLElement>('[aria-selected=true]')?.focus()
    onClose?.(id)
  }
  const tab = (t: TabItem<T>) => (
    <button type="button" key={t.id} role="tab" class="tab" aria-selected={t.id === at} tabIndex={t.id === entry ? 0 : -1} data-tab={t.id} disabled={t.isOff} title={t.title ?? (onClose && t.name)} {...t.going} onClick={() => onPick(t.id)}>
      {onClose ? <TabName name={t.name} /> : t.name} {t.count !== undefined && <Pill tone={t.tone}>{t.isExact ? `${t.count}` : t.count}</Pill>}
    </button>
  )
  return (
    <div ref={bar} role="tablist" aria-label={label} class={classes('tabs', more)} onKeyDown={move}>
      {tabs.map(t =>
        onClose ? (
          <span key={t.id} role="presentation" class="tab-box">
            {tab(t)}
            <CloseButton isSmall label={`Close ${t.name}`} onClick={() => close(t.id)} />
          </span>
        ) : (
          tab(t)
        ),
      )}
    </div>
  )
}

type RowProps = Native & { isOn?: boolean; isLine?: boolean; isMenu?: boolean }
export const Row = ({ isOn, isLine, isMenu, class: more, ...rest }: RowProps) => (
  <button type="button" class={classes('link side-row', isLine && 'line', more, isOn && !isMenu && 'sel')} aria-current={isOn ? 'page' : undefined} {...rest} />
)

type RowBoxProps = { isOn?: boolean; isLine?: boolean; class?: string; children: ComponentChildren; [data: `data-${string}`]: string | undefined }
export const RowBox = ({ isOn, isLine, class: more, ...rest }: RowBoxProps) => <div class={classes('side-row', isLine && 'line', more, isOn && 'sel')} {...rest} />

export const GlyphBox = ({ look, isBig }: { look: Pick<Look, 'glyph' | 'tone'>; isBig?: boolean }) => (
  <span class={`glyph-box${isBig ? ' big' : ''}`} data-tone={look.tone} aria-hidden="true">
    <Glyph mark={look.glyph} size={isBig ? 16 : 14} />
  </span>
)

export const Check = ({ on, onChange, children, label, disabled, title }: { on: boolean; onChange: (on: boolean) => void; children?: ComponentChildren; label?: string; disabled?: boolean; title?: string }) => (
  <label class="check" title={title}>
    <input type="checkbox" aria-label={label} checked={on} disabled={disabled} onChange={e => onChange((e.target as HTMLInputElement).checked)} />
    {children}
  </label>
)

export function LineCount({ add, del }: { add: number; del: number }) {
  return (
    <span class="line-count">
      <span class={add ? 'add' : 'none'}>+{add}</span>
      <span class={del ? 'del' : 'none'}>−{del}</span>
    </span>
  )
}

type Step = { label: string; title?: string; onClick: () => void; disabled?: boolean }
export function Stepper({ prev, next, at, of, isVertical, isSmall }: { prev: Step; next: Step; at?: number; of?: number; isVertical?: boolean; isSmall?: boolean }) {
  const button = (s: Step, d: string) => (
    <Button icon={d} size={isSmall ? 'small' : undefined} aria-label={s.label} title={s.title ?? s.label} disabled={s.disabled} onClick={s.onClick} />
  )
  return (
    <span class="stepper">
      {button(prev, isVertical ? ICON.stepUp : ICON.stepLeft)}
      {of !== undefined && (
        <span class="sub">
          {at ?? '–'} of {of}
        </span>
      )}
      {button(next, isVertical ? ICON.stepDown : ICON.stepRight)}
    </span>
  )
}

export const Banner = ({ tone, isFlat, isSmall, role, testId, children }: { tone?: Tone; isFlat?: boolean; isSmall?: boolean; role?: 'alert' | 'status'; testId?: string; children: ComponentChildren }) => (
  <div class={`banner${isFlat ? ' flat' : ''}${isSmall ? ' small' : ''}`} data-tone={tone ?? 'quiet'} role={role} data-testid={testId}>
    {children}
  </div>
)

type DialogProps = { label: string; title?: ComponentChildren; close: () => void; width: 'small' | 'medium' | 'large' | 'wide' | 'auto'; isHigh?: boolean; aside?: ComponentChildren; footer?: ComponentChildren; children: ComponentChildren; testId?: string; isCloseFocused?: boolean; onKeyDown?: (e: KeyboardEvent) => void }
export function Dialog({ label, title = label, close, width, isHigh, aside, footer, children, testId, isCloseFocused, onKeyDown }: DialogProps) {
  return (
    <>
      <Scrim close={close} />
      <div role="dialog" aria-modal="true" aria-label={label} class={`dialog ${isHigh ? 'high' : 'centered'} w-${width}`} data-testid={testId} onKeyDown={onKeyDown}>
        <header>
          <h2 class="grow">{title}</h2>
          {aside}
          <CloseButton isFocused={isCloseFocused} onClick={close} />
        </header>
        {children}
        {footer && <footer>{footer}</footer>}
      </div>
    </>
  )
}

import type { ComponentChildren, HTMLAttributes } from 'preact'
import { Glyph, ICON } from './icons.tsx'
import type { Mark } from './marks.ts'
import { Scrim, autoFocus } from './ui.tsx'
import type { Look, Tone } from './states.ts'
import { Button, IconButton } from './button.tsx'

export const CloseButton = ({ label = 'Close', title, onClick, isSmall, isFocused }: { label?: string; title?: string; onClick: () => void; isSmall?: boolean; isFocused?: boolean }) => (
  <IconButton icon={ICON.close} label={label} title={title} isSmall={isSmall} ref={isFocused ? autoFocus : undefined} onClick={onClick} />
)

export const RemoveButton = ({ label, title, onClick, isSmall, disabled }: { label: string; title?: string; onClick: () => void; isSmall?: boolean; disabled?: boolean }) => (
  <IconButton icon={ICON.close} label={label} title={title} isSmall={isSmall} isStop disabled={disabled} onClick={onClick} />
)

type BadgeProps = { look?: Pick<Look, 'glyph' | 'tone' | 'name'>; tone?: Tone; mark?: Mark; isSmall?: boolean; title?: string; children?: ComponentChildren }
export const Badge = ({ look, tone = look?.tone, mark = look?.glyph, isSmall, title, children = look?.name }: BadgeProps) => (
  <span class={`badge${isSmall ? ' small' : ''}`} data-tone={tone} title={title}>
    {mark && <Glyph mark={mark} size={13} />}
    <span class="ellipsis">{children}</span>
  </span>
)

export const Pill = ({ tone, title, children }: { tone?: Tone; title?: string; children: ComponentChildren }) => (
  <span class="pill" data-tone={tone} title={title}>
    {children}
  </span>
)

export const Tag = ({ title, children }: { title?: string; children: ComponentChildren }) => (
  <span class="tag" title={title}>
    {children}
  </span>
)

type InkProps = Omit<HTMLAttributes<HTMLElement>, 'style'> & { color: string | undefined; as?: 'span' | 'b' | 'td' | 'dd' }
export function Ink({ color, as = 'span', ...rest }: InkProps) {
  const Text = as as 'span'
  return <Text {...rest} style={{ color }} />
}

export const Dot = ({ color, size = 7, title }: { color: string; size?: 7 | 8; title?: string }) => <Ink class={`dot${size} inked`} title={title} color={color} />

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

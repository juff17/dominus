import type { ButtonHTMLAttributes } from 'preact'
import { Glyph, Icon } from './icons.tsx'

export type Native = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'type' | 'size' | 'class' | 'label' | 'icon'> & { class?: string; [data: `data-${string}`]: string | boolean | undefined }

export const classes = (...names: (string | false | undefined)[]): string => names.filter(Boolean).join(' ')

type ButtonProps = Native & { kind?: 'main' | 'run' | 'quiet' | 'danger'; size?: 'small' | 'big'; icon?: string; isSubmit?: boolean }
export const Button = ({ kind, size, icon, isSubmit, class: more, children, ...rest }: ButtonProps) => (
  <button type={isSubmit ? 'submit' : 'button'} class={classes('b', kind && `b-${kind}`, size && `b-${size}`, more)} {...rest}>
    {icon && <Icon d={icon} size={14} width={2} />}
    {kind === 'run' && <Glyph mark="▶" size={12} />}
    {children}
  </button>
)

type IconButtonProps = Native & { icon: string; label: string; isSmall?: boolean; isStop?: boolean }
export const IconButton = ({ icon, label, title = label, isSmall, isStop, class: more, ...rest }: IconButtonProps) => (
  <button type="button" class={classes('icon-btn', isSmall && 'small', isStop && 'stops', more)} aria-label={label} title={title} {...rest}>
    <Icon d={icon} size={isSmall ? 12 : 14} width={isSmall ? 2.2 : 2} />
  </button>
)

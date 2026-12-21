import type { ComponentChildren } from 'preact'
import { useRef } from 'preact/hooks'
import { CloseButton, GlyphBox } from '../parts.tsx'
import type { Look } from '../states.ts'
import { ICON, Icon, useClickAway } from '../ui.tsx'
import { AgentWhere, type Named } from './board.tsx'

type HeadProps = { look: Look; a: Named; sub: string; isDocked: boolean; isOpen: boolean; onDetails: () => void; more?: ComponentChildren; main?: ComponentChildren; pop?: ComponentChildren }
export function SessionHead({ look, a, sub, isDocked, isOpen, onDetails, more, main, pop }: HeadProps) {
  return (
    <header class="head session-head">
      <GlyphBox look={look} isBig />
      <span class="grow">
        <h1 class="pane-title clamp2" title={a.title} data-testid="session-title">
          {a.title}
        </h1>
        <span data-testid="session-where">
          <AgentWhere a={a} refsClass={isDocked ? 'only-narrow' : ''} />
        </span>
        <span class="sub">{sub}</span>
      </span>
      <button type="button" class={`b b-line ${isDocked ? 'only-narrow' : ''}`} data-keeps-panel aria-expanded={isOpen} onClick={onDetails}>
        <Icon d={ICON.panel} size={14} width={2} />
        Details
      </button>
      {more}
      {main}
      {pop}
    </header>
  )
}

export function Inspector({ isDocked, isOpen, close, children }: { isDocked: boolean; isOpen: boolean; close: () => void; children: ComponentChildren }) {
  const me = useRef<HTMLElement>(null)
  useClickAway(me, isOpen, close)
  return (
    <aside ref={me} class={`stack inspector ${isDocked ? '' : 'floating'} ${isOpen ? 'open drawer' : ''}`} aria-label="Inspector">
      <div class="over-head">
        <h2 class="grow">Details</h2>
        <CloseButton label="Hide details" onClick={close} />
      </div>
      {children}
    </aside>
  )
}

export const SessionFacts = ({ children, note }: { children: ComponentChildren; note?: string }) => (
  <section aria-label="This session" class="session-facts">
    <h2 class="side-label">This session</h2>
    <dl class="facts">{children}</dl>
    {note && <p class="sub">{note}</p>}
  </section>
)

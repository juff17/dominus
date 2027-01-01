import type { ComponentChildren } from 'preact'
import { useRef } from 'preact/hooks'
import { CloseButton, Badge } from '../parts.tsx'
import type { Look } from '../states.ts'
import { ICON } from '../icons.tsx'
import { useClickAway } from '../ui.tsx'
import { AgentRefs, type Named } from './board.tsx'
import { RoleTag } from './roles.tsx'
import { Button } from '../button.tsx'

type HeadProps = { look: Look; a: Named; sub: ComponentChildren; isDocked: boolean; isOpen: boolean; onDetails: () => void; more?: ComponentChildren; main?: ComponentChildren; pop?: ComponentChildren }
export function SessionHead({ look, a, sub, isDocked, isOpen, onDetails, more, main, pop }: HeadProps) {
  return (
    <header class="head session-head">
      <span class="grow">
        <span class="session-name">
          <h1 class="pane-title ellipsis" title={a.title} data-testid="session-title">
            {a.title}
          </h1>
          <Badge look={look} />
        </span>
        <span class="sub session-where" data-testid="session-where">
          <span>
            <RoleTag role={a.role} />
            {a.role && ' · '}
            {sub}
          </span>
          <AgentRefs a={a} refsClass={isDocked ? 'only-narrow' : ''} />
        </span>
      </span>
      <Button icon={ICON.panel} class={isDocked ? 'only-narrow' : undefined} data-keeps-panel aria-expanded={isOpen} onClick={onDetails}>
        Details
      </Button>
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

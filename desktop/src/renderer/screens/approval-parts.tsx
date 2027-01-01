import type { ComponentChildren } from 'preact'
import { type AgoOf, useAges } from '../api.ts'
import { Badge, Check, LineCount, Shimmer, Tag } from '../parts.tsx'
import { Tone } from '../states.ts'
import { Icon } from '../icons.tsx'
import { classes } from '../button.tsx'
import { ForgeText } from './draft-markdown.tsx'

export const IconBox = ({ icon, tone, isBig }: { icon: string; tone: Tone; isBig?: boolean }) => (
  <span class={`glyph-box${isBig ? ' big' : ''}`} data-tone={tone} aria-hidden="true">
    <Icon d={icon} size={isBig ? 16 : 14} width={2.2} />
  </span>
)

export const RowText = ({ top, sub, title, isFailed, isTall, isRunning }: { top: string; sub: string; title?: string; isFailed?: boolean; isTall?: boolean; isRunning?: boolean }) => (
  <span class="ap-text">
    <b class={classes(isTall ? 'clamp2' : 'ellipsis', isRunning && 'sub')} title={title}>
      {top}
    </b>
    {isRunning ? (
      <Shimmer class="sub">{sub}</Shimmer>
    ) : (
      <span class={`ellipsis ${isFailed ? 'in-tone' : 'sub'}`} data-tone={isFailed ? Tone.Danger : undefined} title={sub}>
        {sub}
      </span>
    )}
  </span>
)

type HeadProps = { box: ComponentChildren; repo?: string; name?: string; title: string; action?: { action: string; detail: string }; isClamped?: boolean; testId?: string; sub: (ago: AgoOf) => readonly (string | undefined)[]; children?: ComponentChildren }
export function DetailHead({ box, repo, name, title, action, isClamped, testId, sub, children }: HeadProps) {
  const said = useAges(ago => sub(ago).filter(Boolean).join(' · '))
  return (
    <header class="ap-head">
      {box}
      <span class="ap-said">
        {(repo || name) && (
          <nav aria-label="Where this is" class="ellipsis sub">
            {repo && <span class="side-label">{repo}</span>}
            {repo && name && <span aria-hidden="true">{' › '}</span>}
            {name && <b title={name}>{name}</b>}
          </nav>
        )}
        <h2 class={`pane-title${isClamped ? ' clamp2' : ''}`} title={isClamped ? title : undefined} data-testid={testId}>
          {title}
        </h2>
        {action && (
          <span class="ap-action" data-testid="proposal-action">
            <b>{action.action}</b>
            {action.detail && ` · ${action.detail}`}
          </span>
        )}
        <span class="sub">{said}</span>
      </span>
      {children}
    </header>
  )
}

export type Commit = { sha: string; subject?: string; added?: number; removed?: number }
type Keep = { on: boolean; disabled: boolean; onChange: (on: boolean) => void }
export function CommitRow({ c, keep, isDropped, isRemoved }: { c: Commit; keep?: Keep; isDropped?: boolean; isRemoved?: boolean }) {
  const sha = c.sha.slice(0, 7)
  const about = (
    <>
      <span class="mono ap-sha">{sha}</span>
      <span class="ellipsis grow" title={c.subject}>
        {c.subject}
      </span>
      {isDropped && <Tag>Dropped</Tag>}
      {isRemoved && <Badge isSmall tone={Tone.Danger}>Removed</Badge>}
      <LineCount add={c.added ?? 0} del={c.removed ?? 0} />
    </>
  )
  return (
    <div class={`ap-commit${isDropped ? ' dropped' : ''}`}>
      {keep ? (
        <Check label={`Keep ${sha}`} {...keep}>
          {about}
        </Check>
      ) : (
        about
      )}
    </div>
  )
}

export function Thread({ thread: { author, where, body }, testId }: { thread: { author?: string; where?: string; body?: string }; testId?: string }) {
  return (
    <div class="ap-part">
      <span class="lbl">{[author ? `@${author}` : 'The thread', where].filter(Boolean).join(' · ')}</span>
      <div class="quote forge-comment" data-testid={testId}>
        <ForgeText body={body ?? ''} label="Comment" />
      </div>
    </div>
  )
}

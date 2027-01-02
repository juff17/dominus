import type { ComponentChildren } from 'preact'
import type { ProposalSummary } from '../api.ts'
import { actOn } from '../endpoints.ts'
import { Tone } from '../states.ts'
import { ICON } from '../icons.tsx'
import { aboutOf, actionLine } from './approval-look.ts'
import { IconBox, RowText } from './approval-parts.tsx'

type UnderWayProps = { box: ComponentChildren; title: string; message: string; action: string; onClick: () => void; dismiss?: () => void }
export function UnderWay({ box, title, message, action, onClick, dismiss }: UnderWayProps) {
  return (
    <div class="ap-row ap-still">
      {box}
      <RowText top={title} title={`${title}\n${message}`} sub={message} />
      <button type="button" class="link quiet-link" onClick={onClick}>
        {action}
      </button>
      {dismiss && (
        <button type="button" class="link quiet-link" onClick={dismiss}>
          Dismiss
        </button>
      )}
    </div>
  )
}

export function Scheduled({ list }: { list: ProposalSummary[] }) {
  return (
    <div data-testid="scheduled" class="ap-group">
      <span class="side-label" data-tone={Tone.Info}>
        Scheduled
      </span>
      {list.map(p => (
        <UnderWay key={p.id} box={<IconBox icon={ICON.clock} tone={Tone.Info} />} title={aboutOf(p)} message={[actionLine(p), p.result?.message || 'runs once what it waits on is done'].join(' · ')} action="Reject" onClick={() => void actOn('POST /v1/proposals/{proposalId}/reject', { proposalId: p.id })} />
      ))}
    </div>
  )
}

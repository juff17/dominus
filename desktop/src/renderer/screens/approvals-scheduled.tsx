import { type ProposalSummary, act, enc } from '../api.ts'
import { ICON, Icon } from '../ui.tsx'

export function Scheduled({ list }: { list: ProposalSummary[] }) {
  return (
    <div data-testid="scheduled" style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      <span style={{ padding: '8px 8px 2px', fontSize: 11, fontWeight: 700, letterSpacing: '.06em', color: 'var(--note)' }}>SCHEDULED</span>
      {list.map(p => (
        <div key={p.id} data-scheduled={p.id} style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '7px 8px', borderRadius: 8, background: 'rgba(143, 211, 234, 0.08)', border: '1px solid rgba(143, 211, 234, 0.22)' }}>
          <span style={{ color: 'var(--note)', display: 'flex' }}>
            <Icon d={ICON.clock} size={14} width={1.9} />
          </span>
          <span class="grow" style={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }}>
            <span class="ellipsis" style={{ fontWeight: 600, fontSize: 12.5 }} title={p.title}>
              {p.title}
            </span>
            <span class="ellipsis sub" style={{ fontSize: 11.5 }} title={p.result?.message}>
              {p.result?.message || 'runs once what it waits on is done'}
            </span>
          </span>
          <button type="button" class="link sub" style={{ fontSize: 11 }} onClick={() => void act('POST', `/v1/proposals/${enc(p.id)}/reject`)}>
            Cancel
          </button>
        </div>
      ))}
    </div>
  )
}

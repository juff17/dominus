import type { Tally } from '../../../../backend/services/monitors/tally.ts'
import { Ink } from '../parts.tsx'
import { ICON, Icon } from '../ui.tsx'
import { WHEEL, wheelOf } from './wheel-model.ts'
import { openLink } from './worklinks.ts'

export function Wheel({ tally }: { tally: Tally | null }) {
  const look = tally && wheelOf(tally)
  if (!look) return null
  return (
    <span class="wheel" title={look.tip}>
      <svg class="wheel-ring" width={WHEEL.size} height={WHEEL.size} viewBox={`0 0 ${WHEEL.size} ${WHEEL.size}`} role="img" aria-label={look.tip} stroke-width={WHEEL.stroke}>
        {look.arcs.map(a => (
          <path key={a.path} class={a.isLive ? 'live' : undefined} d={a.path} stroke={a.color} />
        ))}
      </svg>
      <Ink class="mono" aria-hidden="true" color={look.color}>
        {look.text}
      </Ink>
    </span>
  )
}

export const OpenIcon = ({ url, label }: { url: string; label: string }) => (
  <button type="button" class="icon-btn small" aria-label={label} title={label} onClick={() => openLink(url)}>
    <Icon d={ICON.external} size={12} width={2.2} />
  </button>
)

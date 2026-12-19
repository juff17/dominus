import type { Tally } from '../../../../backend/services/monitors/tally.ts'
import { ICON, Icon } from '../ui.tsx'
import { wheelOf } from './wheel-model.ts'
import { openLink } from './worklinks.ts'

export function Wheel({ tally }: { tally: Tally | null }) {
  const look = tally && wheelOf(tally)
  if (!look) return null
  return (
    <span class="wheel" title={look.tip}>
      <span class="wheel-ring" role="img" aria-label={look.tip}>
        <span style={{ background: look.still }} />
        {look.live && <span class="live" style={{ background: look.live }} />}
      </span>
      <span class="mono" aria-hidden="true" style={{ color: look.color }}>
        {look.text}
      </span>
    </span>
  )
}

export const OpenIcon = ({ url, label }: { url: string; label: string }) => (
  <button type="button" class="open-icon" aria-label={label} title={label} onClick={() => openLink(url)}>
    <Icon d={ICON.popOut} size={13} width={2} />
  </button>
)

import type { ComponentChildren } from 'preact'
import { send } from '../endpoints.ts'
import { changes, useSync } from '../effects.ts'
import { Chip, Ink } from '../parts.tsx'
import { Tone } from '../states.ts'

const shown = new Map<string, string | null>()
const asking = new Set<string>()
const { tell, useChanges } = changes()

function read(path: string): void {
  if (shown.get(path) || asking.has(path)) return
  asking.add(path)
  void send('GET /v1/tickets/icons', { path }).then(r => {
    asking.delete(path)
    shown.set(path, r.status === 200 && r.body instanceof Uint8Array ? URL.createObjectURL(new Blob([r.body as Uint8Array<ArrayBuffer>], { type: r.type || 'image/svg+xml' })) : null)
    tell()
  })
}

export function JiraIcon({ path, label = '', children }: { path?: string; label?: string; children?: ComponentChildren }) {
  useChanges()
  useSync(() => {
    if (path) read(path)
    return null
  }, [path])
  const src = path ? shown.get(path) : null
  if (src) return <img class="jira-icon" src={src} alt={label} title={label || undefined} width={16} height={16} draggable={false} />
  return src === undefined ? <span class="jira-icon" title={label || undefined} /> : <>{children}</>
}

export const TypeIcon = ({ t }: { t: { type: string; typeIcon?: string } }) => (
  <JiraIcon path={t.typeIcon} label={t.type}>
    <span class="sub ellipsis">{t.type}</span>
  </JiraIcon>
)

export const TicketKey = ({ of }: { of: string }) => (
  <Ink class="mono ticket-key" tone={Tone.Link}>
    {of}
  </Ink>
)

export const TicketTop = ({ t, unit = '' }: { t: { key: string; type: string; typeIcon?: string; points?: number }; unit?: string }) => (
  <>
    <TypeIcon t={t} />
    <TicketKey of={t.key} />
    <span class="grow" />
    {t.points !== undefined && (
      <span class="sub">
        {t.points}
        {unit}
      </span>
    )}
  </>
)

export const Epic = ({ name, color }: { name?: string; color: string | undefined }) =>
  name ? (
    <Chip color={color} title={`Parent: ${name}`}>
      {name}
    </Chip>
  ) : null

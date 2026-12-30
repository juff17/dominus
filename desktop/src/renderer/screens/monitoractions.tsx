import { type Agent, openAgent, stopMonitor } from '../api.ts'
import { watchesWithSession } from '../../../../backend/agents/coders/coder.ts'
import { ICON } from '../icons.tsx'
import { nameOf } from './board.tsx'
import { type MoreAction, MoreActions } from './moreactions.tsx'
import { prLink, ticketLinks, useTicketsOf, webLink } from './worklinks.ts'
import { Button } from '../button.tsx'

type Shown = { key: string; kind: string; group: string; title: string; target: string; url?: string; standIn?: string | null }

function monitorLink(m: Shown, url: string): MoreAction {
  if (m.kind === 'pr') return prLink(/[#!]\d+$/.exec(m.target)?.[0] ?? '', url)
  if (m.kind === 'pipe') return webLink('Pipeline', '', ICON.monitors, url)
  return webLink('Link', '', ICON.note, url)
}

export function MonitorActions({ m, agent, description }: { m: Shown; agent?: Agent; description: string }) {
  const tickets = useTicketsOf(agent?.id)
  const links = [...(m.url ? [monitorLink(m, m.url)] : []), ...ticketLinks(tickets.filter(t => t.url !== m.url))]
  const stop: MoreAction | undefined =
    m.group === 'ended' || m.standIn
      ? undefined
      : { label: 'Stop monitor', short: 'Stop monitor', sub: agent ? (watchesWithSession(m.key) ? 'Its session closes too' : 'Its session keeps running') : undefined, icon: ICON.stop, isDanger: true, onClick: () => void stopMonitor({ key: m.key, description }, agent ? nameOf(agent) : m.title) }
  return (
    <>
      <MoreActions links={links} last={stop} />
      {agent && (
        <Button onClick={() => openAgent(agent)}>
          Go to session
        </Button>
      )}
    </>
  )
}

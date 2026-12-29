import { type Agent, RunGroup, Screen, ago, go, openAgent, stopMonitor, useApi, useLive } from '../api.ts'
import { Ink, Tag } from '../parts.tsx'
import { SideGroup } from '../sidegroup.tsx'
import { Tone } from '../states.ts'
import { Glyph, ICON } from '../icons.tsx'
import { nameOf } from './board.tsx'
import { KIND, RUN_LOOK, type Running } from './running-model.ts'
import { IconButton } from '../button.tsx'

const ORDER = { needs: 0, watching: 1, ended: 2 } as const

export function MonitorGroup({ ql, max }: { ql: string; max: number }) {
  const { snapshot } = useLive()
  const all = useApi<{ monitors: Running[] }>('/v1/monitors').data?.monitors ?? []
  const ownerOf = (m: Running) => snapshot?.agents.find(x => x.id === m.agentId)
  const matches = (m: Running) => {
    const owner = ownerOf(m)
    return !ql || `${m.title} ${m.target} ${KIND[m.kind]} ${owner ? nameOf(owner) : ''}`.toLowerCase().includes(ql)
  }
  const rows = all
    .filter(matches)
    .sort((a, b) => ORDER[a.group] - ORDER[b.group])
    .map(m => ({ id: m.key, m }))
  if (!rows.length) return null
  const live = rows.filter(r => r.m.group !== RunGroup.Ended).length
  return (
    <SideGroup id="monitors" name="Monitors" rows={rows} count={live} isSearching={Boolean(ql)} isShutOnRestart isTail first={max}>
      {({ m }) => <MonitorRow key={m.key} m={m} owner={ownerOf(m)} />}
    </SideGroup>
  )
}

function MonitorRow({ m, owner }: { m: Running; owner?: Agent }) {
  const canStop = m.group !== RunGroup.Ended && !m.standIn
  const description = owner?.monitors.find(x => x.key === m.key)?.description ?? m.title
  const showMonitor = () => void go({ screen: Screen.Monitors, tab: 'running', id: m.key })
  const show = () => (owner ? void openAgent(owner) : showMonitor())
  return (
    <div class={`x-row ${canStop || owner ? 'has-x' : ''} ${canStop && owner ? 'has-go' : ''}`}>
      <button type="button" class="link side-row agent-row" data-monitor={m.key} title={owner ? `Go to ${nameOf(owner)}` : 'Open in Monitors'} onClick={show}>
        <span class="agent-top">
          <Ink color={RUN_LOOK[m.state].color}><Glyph mark={RUN_LOOK[m.state].glyph} /></Ink>
          <Tag>{KIND[m.kind]}</Tag>
          <b class="ellipsis grow">{m.target || m.title}</b>
          <span class="age">{ago(m.lastEvent?.at ?? m.startedAt)}</span>
        </span>
        <span class="mono ellipsis sub agent-doing">
          {m.ended ? m.ended.reason : (m.lastEvent?.line ?? (owner ? nameOf(owner) : ''))}
        </span>
        {m.waits.length > 0 && (
          <span class="agent-doing in-tone" data-tone={Tone.Warn}>
            {m.waits.length} to approve
          </span>
        )}
      </button>
      {owner && (
        <IconButton icon={ICON.monitors} isSmall class="row-x go" label={`Open ${description} in Monitors`} title="Open in Monitors" onClick={showMonitor} />
      )}
      {canStop && (
        <IconButton icon={ICON.stop} isSmall isStop class="row-x" label={`Stop monitor ${description}`} title="Stop monitor" onClick={() => void stopMonitor({ key: m.key, description }, owner ? nameOf(owner) : description)} />
      )}
    </div>
  )
}

import { memo } from 'preact/compat'
import { type Agent, RunGroup, Screen, go, openAgent, stopMonitor, useLive, useNav } from '../api.ts'
import { useGotCurrent } from '../endpoints.ts'
import { Ago, Ink, Row, Tag } from '../parts.tsx'
import { useSameList } from '../samelist.ts'
import { SideGroup } from '../sidegroup.tsx'
import { MONITORS, Tone } from '../states.ts'
import { Glyph, ICON } from '../icons.tsx'
import { nameOf } from './board.tsx'
import { monitorAt } from './monitor-approvals-model.ts'
import { KIND, RUN_LOOK, type Running } from './running-model.ts'
import { IconButton } from '../button.tsx'

const NONE: readonly Running[] = []
const ORDER = { needs: 0, watching: 1, ended: 2 } as const

export function useMonitorRows(ql = '') {
  const { snapshot } = useLive()
  const { route } = useNav()
  const all = useSameList(useGotCurrent('GET /v1/monitors').data?.monitors ?? NONE, m => m.key)
  const ownerOf = (m: Running) => snapshot?.agents.find(x => x.id === m.agentId)
  const matches = (m: Running) => {
    const owner = ownerOf(m)
    return !ql || `${m.title} ${m.target} ${KIND[m.kind]} ${owner ? nameOf(owner) : ''}`.toLowerCase().includes(ql)
  }
  const rows = all
    .filter(matches)
    .sort((a, b) => ORDER[a.group] - ORDER[b.group])
    .map(m => ({ id: m.key, m, owner: ownerOf(m) }))
  const here = route.screen === Screen.Monitors ? monitorAt(all, route.id)?.key : undefined
  return { rows, here, live: rows.filter(r => r.m.group !== RunGroup.Ended) }
}

export function MonitorGroup({ ql, max }: { ql: string; max: number }) {
  const { rows, here, live } = useMonitorRows(ql)
  if (!rows.length) return null
  return (
    <SideGroup id="monitors" name={MONITORS.name} look={MONITORS} rows={rows} selected={here} count={live.length} isSearching={Boolean(ql)} isShutOnRestart first={max}>
      {({ m, owner }) => <MonitorRow key={m.key} m={m} owner={owner} isHere={m.key === here} />}
    </SideGroup>
  )
}

export const MonitorRow = memo(({ m, owner, isHere, opened }: { m: Running; owner?: Agent; isHere: boolean; opened?: () => void }) => {
  const canStop = m.group !== RunGroup.Ended && !m.standIn
  const description = owner?.monitors.find(x => x.key === m.key)?.description ?? m.title
  const open = (show: () => Promise<boolean>) => () => {
    opened?.()
    void show()
  }
  return (
    <div class={`x-row ${canStop || owner ? 'has-x' : ''} ${canStop && owner ? 'has-go' : ''}`}>
      <Row class="agent-row" isOn={isHere} data-monitor={m.key} title={description} onClick={open(() => go({ screen: Screen.Monitors, tab: 'running', id: m.key }))}>
        <span class="agent-top">
          <Ink tone={RUN_LOOK[m.state].tone}><Glyph mark={RUN_LOOK[m.state].glyph} /></Ink>
          <Tag>{KIND[m.kind]}</Tag>
          <b class="ellipsis grow">{m.target || m.title}</b>
          <span class="age"><Ago at={m.lastEvent?.at ?? m.startedAt} /></span>
        </span>
        <span class="ellipsis sub agent-doing">
          {m.ended ? m.ended.reason : (m.lastEvent?.line ?? (owner ? nameOf(owner) : ''))}
        </span>
        {m.waits.length > 0 && (
          <span class="agent-doing in-tone" data-tone={Tone.Warn}>
            {m.waits.length} to approve
          </span>
        )}
      </Row>
      {owner && <IconButton icon={ICON.session} isSmall class="row-x go" label={`Go to session: ${nameOf(owner)}`} title="Go to session" onClick={open(() => openAgent(owner))} />}
      {canStop && (
        <IconButton icon={ICON.stop} isSmall isStop class="row-x" label={`Stop monitor ${description}`} title="Stop monitor" onClick={() => void stopMonitor({ key: m.key, description }, owner ? nameOf(owner) : description)} />
      )}
    </div>
  )
})

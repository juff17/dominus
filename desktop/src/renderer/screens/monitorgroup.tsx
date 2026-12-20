import { type Agent, RunGroup, Screen, ago, go, openAgent, stopMonitor, useApi, useLive } from '../api.ts'
import { SideGroup } from '../sidegroup.tsx'
import { ICON, Icon } from '../ui.tsx'
import { nameOf } from './board.tsx'
import { KIND, type Running, STATE_COLOR, STATE_GLYPH } from './running-model.ts'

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
    <SideGroup id="monitors" name="MONITORS" color="var(--watch)" rows={rows} count={live} isSearching={Boolean(ql)} isShutOnRestart isTail first={max}>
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
      <button type="button" class="link row" data-monitor={m.key} title={owner ? `Open ${nameOf(owner)}` : 'Open in Monitors'} onClick={show} style={{ width: '100%', display: 'flex', flexDirection: 'column', gap: 1, padding: '6px 8px', borderRadius: 'var(--radius-md)' }}>
        <span style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          <span style={{ color: STATE_COLOR[m.state], fontSize: 'var(--text-xs)' }}>{STATE_GLYPH[m.state]}</span>
          <span class="kind">{KIND[m.kind]}</span>
          <span class="ellipsis grow" style={{ fontWeight: 600 }}>
            {m.target || m.title}
          </span>
          <span class="sub age" style={{ fontSize: 'var(--text-xs)' }}>
            {ago(m.lastEvent?.at ?? m.startedAt)}
          </span>
        </span>
        <span class="mono ellipsis sub" style={{ paddingLeft: 17, fontSize: 'var(--text-xs)' }}>
          {m.ended ? m.ended.reason : (m.lastEvent?.line ?? (owner ? nameOf(owner) : ''))}
        </span>
        {m.waits.length > 0 && <span style={{ paddingLeft: 17, fontSize: 'var(--text-xs)', color: 'var(--warn)' }}>▲ {m.waits.length} to approve</span>}
      </button>
      {owner && (
        <button type="button" class="icon-btn row-x go" aria-label={`Open ${description} in Monitors`} title="Open in Monitors" onClick={showMonitor}>
          <Icon d={ICON.monitors} size={13} width={2} />
        </button>
      )}
      {canStop && (
        <button type="button" class="icon-btn row-x" aria-label={`Stop monitor ${description}`} title="Stop monitor" onClick={() => void stopMonitor({ key: m.key, description }, owner ? nameOf(owner) : description)}>
          <Icon d={ICON.close} size={13} width={2} />
        </button>
      )}
    </div>
  )
}

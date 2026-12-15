import { useEffect, useState } from 'preact/hooks'
import { ago, go, openAgent, stopMonitor, useApi, useLive } from '../api.ts'
import { ICON, Icon } from '../ui.tsx'
import { nameOf } from './board.tsx'
import { KIND, type Running, STATE_COLOR, STATE_GLYPH } from './monitors.tsx'

const KEY = 'dominus.sessions.monitorsPanel'
const GROUPS = [
  ['needs', '▲ NEEDS YOU', 'var(--peach)'],
  ['watching', '◉ WATCHING', 'var(--rose)'],
  ['ended', '✓ ENDED', 'var(--subtext0)'],
] as const

const WIDE = 1600
const stored = localStorage.getItem(KEY)
let isOpen = stored ? stored === 'open' : innerWidth >= WIDE
const listeners = new Set<() => void>()
const toggle = () => {
  isOpen = !isOpen
  localStorage.setItem(KEY, isOpen ? 'open' : 'shut')
  for (const l of listeners) l()
}

function usePanelOpen(): boolean {
  const [, tick] = useState(0)
  useEffect(() => {
    const l = () => tick(n => n + 1)
    listeners.add(l)
    return () => {
      listeners.delete(l)
    }
  }, [])
  return isOpen
}

export function MonitorsPanel({ agentId }: { agentId?: string }) {
  const open = usePanelOpen()
  const { snapshot } = useLive()
  const list = useApi<{ monitors: Running[] }>('/v1/monitors').data?.monitors ?? []
  const live = list.filter(m => m.group !== 'ended')
  const needs = list.filter(m => m.group === 'needs').length
  const toggleButton = (
    <button type="button" class="icon-btn" aria-label={open ? 'Hide monitors' : 'Show monitors'} aria-expanded={open} title={open ? 'Hide monitors' : 'Show monitors'} onClick={toggle}>
      <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" style={{ fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round' }}>
        <rect x="3.5" y="4.5" width="17" height="15" rx="2.5" />
        <path d="M15 4.5v15" />
        <path d={open ? 'M9 10l2 2-2 2' : 'M11 10l-2 2 2 2'} />
      </svg>
    </button>
  )
  if (!open)
    return (
      <aside class="monpanel shut" aria-label="Monitors">
        {toggleButton}
        <button type="button" class="link monpanel-count" aria-label={`${live.length} monitors running`} title="Show monitors" onClick={toggle}>
          <Icon d={ICON.monitors} size={16} color={needs ? 'var(--peach)' : 'var(--rose)'} />
          {live.length > 0 && <span style={{ color: needs ? 'var(--peach)' : 'var(--rose)' }}>{live.length}</span>}
        </button>
      </aside>
    )
  const show = (m: Running) => {
    const a = snapshot?.agents.find(x => x.id === m.agentId)
    if (a) void openAgent(a)
    else void go({ screen: 'monitors', tab: 'running', id: m.key })
  }
  return (
    <aside class="monpanel open drawer" aria-label="Monitors">
      <header style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '0 4px' }}>
        <b class="grow">Monitors</b>
        {live.length > 0 && <span class="pill">{live.length}</span>}
        {toggleButton}
      </header>
      {GROUPS.map(([g, name, color]) => {
        const rows = list.filter(m => m.group === g)
        if (!rows.length) return null
        return (
          <div key={g} style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            <span style={{ padding: '4px 8px', fontSize: 11, fontWeight: 600, letterSpacing: '.06em', color }}>{name}</span>
            {rows.map(m => {
              const owner = snapshot?.agents.find(x => x.id === m.agentId)
              const canStop = m.group !== 'ended' && !m.standIn
              const description = owner?.monitors.find(x => x.key === m.key)?.description ?? m.title
              return (
                <div key={m.key} class={`x-row ${canStop ? 'has-x' : ''}`}>
                  <button type="button" class={`link row ${m.agentId === agentId ? 'sel' : ''}`} data-monitor={m.key} title={owner ? `Open ${nameOf(owner)}` : 'Open in Monitors'} onClick={() => show(m)} style={{ width: '100%', display: 'flex', flexDirection: 'column', gap: 2, padding: '6px 8px', borderRadius: 8 }}>
                    <span style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                      <span style={{ color: STATE_COLOR[m.state], fontSize: 11 }}>{STATE_GLYPH[m.state]}</span>
                      <span class="kind">{KIND[m.kind]}</span>
                      <span class="ellipsis grow" style={{ fontWeight: 600 }}>
                        {m.target || m.title}
                      </span>
                      <span class="sub age" style={{ fontSize: 11 }}>
                        {ago(m.lastEvent?.at ?? m.startedAt)}
                      </span>
                    </span>
                    <span class="ellipsis sub" style={{ paddingLeft: 17, fontSize: 11.5 }}>
                      {m.ended ? m.ended.reason : (m.lastEvent?.line ?? (owner ? nameOf(owner) : ''))}
                    </span>
                    {m.waits.length > 0 && (
                      <span style={{ paddingLeft: 17, fontSize: 11, color: 'var(--peach)' }}>▲ {m.waits.length} to approve</span>
                    )}
                  </button>
                  {canStop && (
                    <button type="button" class="icon-btn row-x" aria-label={`Stop monitor ${description}`} title="Stop monitor" onClick={() => void stopMonitor({ key: m.key, description }, owner ? nameOf(owner) : description)}>
                      <Icon d={ICON.close} size={13} width={2} />
                    </button>
                  )}
                </div>
              )
            })}
          </div>
        )
      })}
      {!list.length && (
        <span class="sub" style={{ padding: '4px 8px', fontSize: 12 }}>
          No monitors running.
        </span>
      )}
      <button type="button" class="link" onClick={() => void go({ screen: 'monitors' })} style={{ padding: '4px 8px', fontSize: 12, fontWeight: 500, color: 'var(--patina)', textAlign: 'left' }}>
        Open Monitors →
      </button>
    </aside>
  )
}

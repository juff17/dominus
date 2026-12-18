import { useEffect, useState } from 'preact/hooks'
import { D, type Screen, useNav } from '../api.ts'
import { ICON, Icon } from '../ui.tsx'
import { toggleTermPanel, useTermPanel } from './termpanel.tsx'

const NAME: Record<Screen, string> = {
  hub: 'Hub',
  board: 'Board',
  session: 'Sessions',
  logs: 'Logs',
  monitors: 'Monitors',
  approvals: 'Approvals',
  tickets: 'Tickets',
  todo: 'Todo',
  diagrams: 'Diagrams',
  automations: 'Automations',
  settings: 'Settings',
}

const MINIMIZE = 'M1 5.5h8'
const MAXIMIZE = 'M1.5 1.5h7v7h-7z'
const RESTORE = 'M1.5 3.5h5v5h-5zM3.5 3.5v-2h5v5h-2'
const CLOSE = 'M1.5 1.5l7 7M8.5 1.5l-7 7'

function WinButton({ label, d, onClick, isClose = false }: { label: string; d: string; onClick: () => void; isClose?: boolean }) {
  return (
    <button type="button" class={`win-btn${isClose ? ' close' : ''}`} aria-label={label} title={label} onClick={onClick}>
      <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" style={{ fill: 'none', stroke: 'currentColor', strokeWidth: 1 }}>
        <path d={d} />
      </svg>
    </button>
  )
}

export function TitleBar() {
  const { route } = useNav()
  const [isMaximized, setMaximized] = useState(false)
  const { isOpen } = useTermPanel()
  useEffect(() => {
    void D().win.isMaximized().then(setMaximized)
    return D().win.onMaximized(setMaximized)
  }, [])
  return (
    <header class="titlebar" data-testid="titlebar">
      <span class="title">
        <Icon d={ICON[route.screen]} size={15} color="var(--overlay2)" />
        <span class="ellipsis">{NAME[route.screen]}</span>
      </span>
      <div class="win-btns">
        <button type="button" class={`win-btn${isOpen ? ' on' : ''}`} data-termpanel-toggle aria-label="Terminal" aria-pressed={isOpen} title="Terminal (Ctrl+`)" onClick={toggleTermPanel}>
          <Icon d={ICON.terminal} size={15} />
        </button>
        <WinButton label="Minimize" d={MINIMIZE} onClick={() => D().win.minimize()} />
        <WinButton label={isMaximized ? 'Restore' : 'Maximize'} d={isMaximized ? RESTORE : MAXIMIZE} onClick={() => D().win.maximize()} />
        <WinButton label="Close" d={CLOSE} onClick={() => D().win.close()} isClose />
      </div>
    </header>
  )
}

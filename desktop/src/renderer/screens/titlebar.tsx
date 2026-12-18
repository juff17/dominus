import { type Screen, useNav } from '../api.ts'
import { ICON, Icon } from '../ui.tsx'
import { WindowsMenu } from './popout.tsx'
import { toggleTermPanel, useTermPanel } from './termpanel.tsx'
import { WinButtons } from './winbuttons.tsx'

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

export function TitleBar() {
  const { route } = useNav()
  const { isOpen } = useTermPanel()
  return (
    <header class="titlebar" data-testid="titlebar">
      <span class="title">
        <Icon d={ICON[route.screen]} size={15} color="var(--overlay2)" />
        <span class="ellipsis">{NAME[route.screen]}</span>
      </span>
      <div class="win-btns">
        <WindowsMenu />
        <button type="button" class={`win-btn${isOpen ? ' on' : ''}`} data-termpanel-toggle aria-label="Terminal" aria-pressed={isOpen} title="Terminal (Ctrl+`)" onClick={toggleTermPanel}>
          <Icon d={ICON.terminal} size={15} />
        </button>
        <WinButtons />
      </div>
    </header>
  )
}

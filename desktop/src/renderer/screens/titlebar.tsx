import { type Screen, useNav } from '../api.ts'
import { IconButton } from '../button.tsx'
import { ICON } from '../icons.tsx'
import { ToolSlot } from '../pagetools.tsx'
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
      <h1>{NAME[route.screen]}</h1>
      <ToolSlot />
      <WindowsMenu />
      <IconButton icon={ICON.sidePanel} class="term-toggle" data-termpanel-toggle label="Terminal" title="Terminal (Ctrl+`)" aria-pressed={isOpen} onClick={toggleTermPanel} />
      <span class="bar-rule" aria-hidden="true" />
      <div class="win-btns">
        <WinButtons />
      </div>
    </header>
  )
}

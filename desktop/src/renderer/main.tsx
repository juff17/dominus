import { render } from 'preact'
import 'preact/compat'
import { useEffect } from 'preact/hooks'
import { currentNav, D, holdToast, openDialog, opened, startLive, useFailures, useLive, useNav, useQuestion, useSetting, useToast } from './api.ts'
import { schemeOf } from './codecolours.ts'
import { showCodeColours } from './codethemes.ts'
import { Approvals } from './screens/approvals.tsx'
import { Board } from './screens/board.tsx'
import { Diagrams } from './screens/diagrams.tsx'
import { Monitors } from './screens/monitors.tsx'
import { Nav } from './screens/nav.tsx'
import { NewAgent } from './screens/newagent.tsx'
import { Palette } from './screens/palette.tsx'
import { Session } from './screens/session.tsx'
import { Settings } from './screens/settings.tsx'
import { Tickets } from './screens/tickets.tsx'
import { TitleBar } from './screens/titlebar.tsx'
import { TodoScreen } from './screens/todo.tsx'
import { AskDialog } from './ui.tsx'
import { links } from './refs.ts'

const SCREENS = { board: Board, session: Session, monitors: Monitors, approvals: Approvals, tickets: Tickets, todo: TodoScreen, diagrams: Diagrams, settings: Settings }

function App() {
  const { route, dialog } = useNav()
  const codeColours = useSetting('general.codeColours')
  useEffect(() => showCodeColours(schemeOf(codeColours)), [codeColours])
  const { isUp, isDown, snapshot } = useLive()
  const failed = useFailures()
  const toast = useToast()
  const question = useQuestion()
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return
      if ((e.target as HTMLElement | null)?.closest('.xterm')) return
      if (currentNav().dialog) return
      const key = e.key.toLowerCase()
      if (key === 'k') {
        e.preventDefault()
        openDialog('palette')
      } else if (key === 'n') {
        e.preventDefault()
        openDialog('newAgent', {})
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  const Screen = SCREENS[route.screen]
  return (
    <>
      <TitleBar />
      <div class="shell">
        <Nav />
        <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
          {!isUp && snapshot && (
            <div class="banner" role="alert" style={{ borderRadius: 0 }}>
              Lost dominusd; reconnecting. What you see may be out of date.
            </div>
          )}
          {isDown && !snapshot && (
            <div class="banner" role="alert" style={{ borderRadius: 0 }}>
              Can’t reach dominusd; still trying. Nothing here is live yet, and empty lists may not be empty.
            </div>
          )}
          {isUp && failed.length > 0 && (
            <div class="banner" role="alert" data-testid="read-failed" style={{ borderRadius: 0 }}>
              Couldn’t read {failed.map(f => `${f.path} (${f.message})`).join(', ')}. What’s shown may be out of date or missing.
            </div>
          )}
          {snapshot?.stale && <div class="banner" style={{ borderRadius: 0 }}>{snapshot.stale}</div>}
          <div class="screen" style={{ flex: 1, minHeight: 0, display: 'flex' }}>
            <Screen />
          </div>
        </div>
        {dialog === 'newAgent' && <NewAgent />}
        {dialog === 'palette' && <Palette />}
        {question && <AskDialog key={question.text} q={question} />}
        {toast && (
          <div class={`toast ${toast.isOk ? '' : 'bad'}`} role="status" data-testid="toast" onMouseEnter={() => holdToast(true)} onMouseLeave={() => holdToast(false)}>
            {links(toast.message).map((x, i) =>
              x.url ? (
                <a
                  key={i}
                  href={x.url}
                  title={x.url}
                  onClick={e => {
                    e.preventDefault()
                    void D().open.url(x.url as string).then(opened)
                  }}
                >
                  {x.text}
                </a>
              ) : (
                x.text
              ),
            )}
          </div>
        )}
      </div>
    </>
  )
}

startLive()
render(<App />, document.getElementById('app') as HTMLElement)

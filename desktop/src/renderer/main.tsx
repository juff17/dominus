import { render } from 'preact'
import 'preact/compat'
import { useEffect, useState } from 'preact/hooks'
import { currentNav, D, holdToast, openDialog, opened, startLive, useFailures, useLive, useNav, useQuestion, useSetting, useToast } from './api.ts'
import { schemeOf } from './codecolors.ts'
import { showCodeColors } from './codethemes.ts'
import { Approvals } from './screens/approvals-screen.tsx'
import { Board } from './screens/board.tsx'
import { Diagrams } from './screens/diagrams.tsx'
import { Monitors } from './screens/monitors.tsx'
import { Nav } from './screens/nav.tsx'
import { NewAgent } from './screens/newagent.tsx'
import { Palette } from './screens/palette.tsx'
import { Session } from './screens/session.tsx'
import { Settings } from './screens/settings.tsx'
import { TermPanel } from './screens/termpanel.tsx'
import { Tickets } from './screens/tickets.tsx'
import { TitleBar } from './screens/titlebar.tsx'
import { TodoScreen } from './screens/todo.tsx'
import { AskDialog } from './ui.tsx'
import { links } from './refs.ts'

const SCREENS = { board: Board, session: Session, monitors: Monitors, approvals: Approvals, tickets: Tickets, todo: TodoScreen, diagrams: Diagrams, settings: Settings }

type Notice = Awaited<ReturnType<ReturnType<typeof D>['app']['notice']>>

function useNotice(): Notice {
  const [notice, setNotice] = useState<Notice>(null)
  useEffect(() => {
    void D().app.notice().then(n => n && setNotice(n))
    return D().app.onNotice(setNotice)
  }, [])
  return notice
}

function App() {
  const { route, dialog } = useNav()
  const codeColors = useSetting('general.codeColors')
  useEffect(() => showCodeColors(schemeOf(codeColors)), [codeColors])
  const { isUp, isDown, snapshot } = useLive()
  const failed = useFailures()
  const toast = useToast()
  const question = useQuestion()
  const notice = useNotice()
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
          {notice?.kind === 'update' && (
            <div class="banner" data-testid="update" style={{ borderRadius: 0, display: 'flex', alignItems: 'center', gap: 12 }}>
              <span style={{ flex: 1 }}>Dominus {notice.version} is out. Updating restarts the app; your agents keep running.</span>
              <button type="button" class="b" onClick={() => void D().app.update()}>
                Update
              </button>
            </div>
          )}
          {notice?.kind === 'plugin' && (
            <div class="banner" data-testid="plugin-skew" style={{ borderRadius: 0 }}>
              Claude Code runs the Dominus plugin {notice.plugin}, not {notice.app}: run claude plugin update dominus@dominus --scope user, then /reload-plugins in open
              sessions.
            </div>
          )}
          {notice?.kind === 'skew' && (
            <div class="banner" role="alert" data-testid="skew" style={{ borderRadius: 0, display: 'flex', alignItems: 'center', gap: 12 }}>
              <span style={{ flex: 1 }}>
                This window runs Dominus {notice.app}, but dominusd runs {notice.daemon}. Restart Dominus so both run the same version.
              </span>
              <button type="button" class="b" onClick={() => void D().app.restart()}>
                Restart Dominus
              </button>
            </div>
          )}
          <div class="screen" style={{ flex: 1, minHeight: 0, display: 'flex' }}>
            <Screen />
          </div>
        </div>
        <TermPanel />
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

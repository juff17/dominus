import { render } from 'preact'
import 'preact/compat'
import { useEffect, useState } from 'preact/hooks'
import { pageOf } from '../../../backend/settings/pages.ts'
import { PopKind, type PopAddress, PopTab, routeOfHash } from '../main/popaddress.ts'
import { D, Dialog, Screen, currentNav, go, holdToast, openDialog, opened, pin, popped, startLive, useFailures, useLive, useNav, useQuestion, useSetting, useToast } from './api.ts'
import { schemeOf } from './codecolors.ts'
import { showCodeColors } from './codethemes.ts'
import { Approvals } from './screens/approvals-screen.tsx'
import { Automations } from './screens/automations.tsx'
import { Board } from './screens/board.tsx'
import { Diagrams } from './screens/diagrams.tsx'
import { Hub } from './screens/hub/screen.tsx'
import { Logs } from './screens/logs/screen.tsx'
import { Monitors } from './screens/monitors.tsx'
import { Nav } from './screens/nav.tsx'
import { NewAgent } from './screens/newagent.tsx'
import { Palette } from './screens/palette.tsx'
import { ReleaseNotes } from './screens/releasenotes.tsx'
import { PopPage, PopSession } from './screens/popout.tsx'
import { Session } from './screens/session.tsx'
import { Settings } from './screens/settings.tsx'
import { TermPanel } from './screens/termpanel.tsx'
import { Tickets } from './screens/tickets.tsx'
import { TitleBar } from './screens/titlebar.tsx'
import { TodoScreen } from './screens/todo.tsx'
import { UpdateNotice } from './screens/updatenotice.tsx'
import { AskDialog } from './ui.tsx'
import { links } from './refs.ts'
import { startWindows } from './windows.ts'

const SCREENS = { hub: Hub, board: Board, session: Session, logs: Logs, monitors: Monitors, approvals: Approvals, tickets: Tickets, todo: TodoScreen, diagrams: Diagrams, automations: Automations, settings: Settings }

type Notices = Awaited<ReturnType<ReturnType<typeof D>['app']['notices']>>

function useNotices(): Notices {
  const [notices, setNotices] = useState<Notices>({ update: null, warning: null })
  useEffect(() => {
    void D().app.notices().then(setNotices)
    return D().app.onNotices(setNotices)
  }, [])
  return notices
}

function Banners() {
  const { isUp, isDown, snapshot } = useLive()
  const failed = useFailures()
  return (
    <>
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
    </>
  )
}

function ToastNote() {
  const toast = useToast()
  if (!toast) return null
  return (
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
  )
}

function useCodeColors(): void {
  const codeColors = useSetting('general.codeColors')
  useEffect(() => showCodeColors(schemeOf(codeColors)), [codeColors])
}

function PopOut({ at }: { at: PopAddress }) {
  const { dialog } = useNav()
  const question = useQuestion()
  useCodeColors()
  const Screen = at.kind === PopKind.Page ? SCREENS[at.page] : null
  return (
    <>
      {at.kind === PopKind.Agent ? <PopSession id={at.id} first={at.tab ?? PopTab.Terminal} /> : <PopPage page={at.page}>{Screen && <Screen />}</PopPage>}
      <div class="pop-banners">
        <Banners />
      </div>
      {dialog === Dialog.NewAgent && <NewAgent />}
      {question && <AskDialog key={question.text} q={question} />}
      <div class="toasts">
        <ToastNote />
      </div>
    </>
  )
}

function App() {
  const { route, dialog } = useNav()
  useCodeColors()
  const question = useQuestion()
  const { update, warning } = useNotices()
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return
      if ((e.target as HTMLElement | null)?.closest('.xterm')) return
      if (currentNav().dialog) return
      const key = e.key.toLowerCase()
      if (key === 'k') {
        e.preventDefault()
        openDialog(Dialog.Palette)
      } else if (key === 'n') {
        e.preventDefault()
        openDialog(Dialog.NewAgent, {})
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
          <Banners />
          {warning?.kind === 'plugin' && (
            <div class="banner" data-testid="plugin-skew" style={{ borderRadius: 0 }}>
              Claude Code runs the Dominus plugin {warning.plugin}, not {warning.app}: run claude plugin marketplace add
              ~/.local/share/dominus/current && claude plugin update dominus@dominus --scope user, then /reload-plugins in open sessions.
            </div>
          )}
          {warning?.kind === 'skew' && (
            <div class="banner" role="alert" data-testid="skew" style={{ borderRadius: 0, display: 'flex', alignItems: 'center', gap: 12 }}>
              <span style={{ flex: 1 }}>
                This window runs Dominus {warning.app}, but dominusd runs {warning.daemon}. Restart Dominus so both run the same version.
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
        {dialog === Dialog.NewAgent && <NewAgent />}
        {dialog === Dialog.Palette && <Palette />}
        {dialog === Dialog.ReleaseNotes && update && <ReleaseNotes {...update} />}
        {question && <AskDialog key={question.text} q={question} />}
        <div class="toasts">
          {update && warning?.kind !== 'skew' && <UpdateNotice {...update} />}
          <ToastNote />
        </div>
      </div>
    </>
  )
}

if (popped?.kind === PopKind.Agent) pin({ screen: Screen.Session, agentId: popped.id, tab: popped.tab })
else if (popped) pin({ screen: popped.page })
else pin(routeOfHash(location.hash) ?? { screen: pageOf(location.hash.slice(1)) })
let visits = 0
if (!popped) D().win.onGo(route => void go({ ...route, visit: ++visits }))
startLive()
startWindows()
render(popped ? <PopOut at={popped} /> : <App />, document.getElementById('app') as HTMLElement)

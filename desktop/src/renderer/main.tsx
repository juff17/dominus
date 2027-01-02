import { render } from 'preact'
import 'preact/compat'
import { useEffect, useState } from 'preact/hooks'
import { pageOf } from '../../../backend/settings/pages.ts'
import { PopKind, type PopAddress, routeOfHash } from '../main/popaddress.ts'
import { D, Dialog, Screen, closeToast, currentNav, go, holdToast, openDialog, pin, popped, say, startLive, useFailures, useLive, useNav, useQuestion, useSetting, useToast } from './api.ts'
import { ChatText } from '../../../backend/settings/chat-text.ts'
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
import { useTerminalTextSize } from './screens/terminal.tsx'
import { TermPanel } from './screens/termpanel.tsx'
import { Tickets } from './screens/tickets.tsx'
import { TitleBar } from './screens/titlebar.tsx'
import { TodoScreen } from './screens/todo.tsx'
import { SkewNotice, UpdateNotice } from './screens/updatenotice.tsx'
import { linkClicks } from './screens/worklinks.ts'
import { showSent } from './screens/logs/state.ts'
import { useSync } from './effects.ts'
import { loadFonts } from './fonts.ts'
import { Banner, CloseButton } from './parts.tsx'
import { moveTogether } from './motion.ts'
import { readName } from './read-names.ts'
import { Tips } from './tips.tsx'
import { useTold } from './readerror.tsx'
import { Tone } from './states.ts'
import { AskDialog } from './ui.tsx'
import { links } from './refs.ts'
import { startWindows } from './windows.ts'
import { startLeaving } from './leavewindow.ts'
import { Marked } from './icons.tsx'
import { isShown } from './toasts.ts'

const SCREENS = { hub: Hub, board: Board, session: Session, logs: Logs, monitors: Monitors, approvals: Approvals, tickets: Tickets, todo: TodoScreen, diagrams: Diagrams, automations: Automations, settings: Settings }

type Notices = Awaited<ReturnType<ReturnType<typeof D>['app']['notices']>>

function useNotices(): Notices {
  const [notices, setNotices] = useState<Notices>({ update: null, warning: null })
  useSync(() => {
    void D().app.notices().then(setNotices)
    return D().app.onNotices(setNotices)
  }, [])
  return notices
}

function Banners() {
  const { isUp, isDown, snapshot } = useLive()
  const isTold = useTold()
  const failed = useFailures().filter(f => !isTold(readName(f.path), f.message))
  return (
    <>
      {!isUp && snapshot && (
        <Banner tone={Tone.Warn} isFlat role="alert">
          Reconnecting to dominusd… What you see may be out of date.
        </Banner>
      )}
      {isDown && !snapshot && (
        <Banner tone={Tone.Warn} isFlat role="alert">
          Connecting to dominusd… Nothing here is live yet, and empty lists may not be empty.
        </Banner>
      )}
      {isUp && failed.length > 0 && (
        <Banner tone={Tone.Danger} isFlat role="alert" testId="read-failed">
          Couldn’t read {failed.map(f => `${readName(f.path)} (${f.message})`).join(', ')}. What’s shown may be out of date or missing.
        </Banner>
      )}
      {snapshot?.stale && (
        <Banner tone={Tone.Warn} isFlat>
          {snapshot.stale}
        </Banner>
      )}
    </>
  )
}

function ToastNote() {
  const toast = useToast()
  const isOff = useSetting('general.toasts') === false
  if (!toast || !isShown(toast, isOff)) return null
  const { action } = toast
  return (
    <div class={`toast ${toast.isOk ? '' : 'bad'}`} role="status" data-testid="toast" onMouseEnter={() => holdToast(true)} onMouseLeave={() => holdToast(false)}>
      <span>
        {links(toast.message).map((x, i) =>
          x.url ? (
            <a key={i} href={x.url} title={x.url} {...linkClicks(x.url)}>
              {x.text}
            </a>
          ) : (
            <Marked key={i}>{x.text}</Marked>
          ),
        )}
      </span>
      {action && (
        <button
          type="button"
          class="text-link"
          onClick={() => {
            closeToast()
            action.run()
          }}
        >
          {action.name}
        </button>
      )}
      <CloseButton label="Dismiss" isSmall onClick={closeToast} />
    </div>
  )
}

function useCodeColors(): void {
  const codeColors = useSetting('general.codeColors')
  useEffect(() => showCodeColors(schemeOf(codeColors)), [codeColors])
}

function useChatText(): void {
  const size = useSetting('general.chatTextSize')
  useSync(() => {
    document.documentElement.dataset.chatText = typeof size === 'string' ? size : ChatText.Default
    return null
  }, [size])
}

function PopOut({ at }: { at: PopAddress }) {
  const { dialog } = useNav()
  const question = useQuestion()
  useCodeColors()
  useChatText()
  useTerminalTextSize()
  const Screen = at.kind === PopKind.Page ? SCREENS[at.page] : null
  return (
    <>
      {at.kind === PopKind.Agent ? <PopSession id={at.id} first={at.tab} /> : <PopPage page={at.page}>{Screen && <Screen />}</PopPage>}
      <div class="pop-banners">
        <Banners />
      </div>
      {dialog === Dialog.NewAgent && <NewAgent />}
      {question && <AskDialog key={question.text} q={question} />}
      <TermPanel />
      <div class="toasts">
        <ToastNote />
      </div>
    </>
  )
}

function App() {
  const { route, dialog } = useNav()
  useCodeColors()
  useChatText()
  useTerminalTextSize()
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
      <div class="shell">
        <Nav />
        <div class="grow col">
          <TitleBar />
          <Banners />
          {warning?.kind === 'plugin' && (
            <Banner tone={Tone.Warn} isFlat testId="plugin-skew">
              Claude Code runs the Dominus plugin {warning.plugin}, not {warning.app}: run claude plugin marketplace add
              ~/.local/share/dominus/current && claude plugin update dominus@dominus --scope user, then /reload-plugins in open sessions.
            </Banner>
          )}
          {warning?.kind === 'skew' && <SkewNotice {...warning} />}
          <div class="screen app-page">
            <Screen />
          </div>
        </div>
        <TermPanel />
        {dialog === Dialog.NewAgent && <NewAgent />}
        {dialog === Dialog.Palette && <Palette />}
        {dialog === Dialog.ReleaseNotes && update && <ReleaseNotes {...update} />}
        {question && <AskDialog key={question.text} q={question} />}
        <div class="toasts">
          {update && (warning?.kind !== 'skew' || warning.why === 'refused') && <UpdateNotice {...update} />}
          <ToastNote />
        </div>
      </div>
    </>
  )
}

if (popped?.kind === PopKind.Agent) pin({ screen: Screen.Session, agentId: popped.id, tab: popped.tab })
else if (popped) pin({ screen: popped.page })
else {
  const sent = routeOfHash(location.hash)
  pin(sent ?? { screen: pageOf(location.hash.slice(1)) })
  if (sent) showSent(sent)
}
let visits = 0
if (!popped)
  D().win.onGo(
    route =>
      void go({ ...route, visit: ++visits }).then(isThere => {
        if (isThere) showSent(route)
      }),
  )
moveTogether()
startLive()
startWindows()
startLeaving()
if (!(await loadFonts())) say({ isOk: false, message: 'Couldn’t load the app’s fonts, so text may look different.' })
render(
  <>
    {popped ? <PopOut at={popped} /> : <App />}
    <Tips />
  </>,
  document.getElementById('app') as HTMLElement,
)

import { useEffect, useRef } from 'preact/hooks'
import { Banner, CloseButton } from '../../src/renderer/parts.tsx'
import { ReadError } from '../../src/renderer/readerror.tsx'
import { Tone } from '../../src/renderer/states.ts'
import { AskDialog, ICON } from '../../src/renderer/ui.tsx'
import { MoreActions } from '../../src/renderer/screens/moreactions.tsx'
import { UpdateNotice } from '../../src/renderer/screens/updatenotice.tsx'
import { TrustNotice } from '../../src/renderer/screens/trust.tsx'
import { HostBanner } from '../../src/renderer/screens/logins.tsx'
import { type Story, cell } from './parts.tsx'
const no = () => {}
const flat = { position: 'static', transform: 'none', left: 'auto', top: 'auto' } as const
const Opened = ({ children, of }: { children: never; of: string }) => { const r = useRef<HTMLDivElement>(null); useEffect(() => { r.current?.querySelector<HTMLElement>(of)?.click() }, []); return <div ref={r}>{children}</div> }
const ask = (o: Record<string, unknown>) => ({ text: '', yes: 'OK', isDanger: false, answer: no, ...o }) as never

export const overlays: Record<string, Story> = {
  dialog: { title: 'Dialog', from: 'parts.tsx Dialog', use: 'A title and what to expect in the header, the form in the middle, the buttons at the bottom right with the main one last. Escape and a click outside close it. Call <Dialog label close width aside footer />, which adds the dark page behind it and keeps Tab inside.', width: 760, body: () => (
    <div class="dialog" style={{ ...flat, width: 560 }}><header><h2 class="grow">Create ticket</h2><span class="sub" style={{ fontSize: 'var(--text-sm)' }}>An agent writes the draft</span><CloseButton onClick={no} /></header><div style={{ padding: 20 }} class="sub">The form goes here.</div><footer><span class="grow" /><button type="button" class="b b-line b-big">Cancel</button><button type="button" class="b b-fill b-big">Write draft</button></footer></div>) },
  menu: { title: 'Menu', from: 'app.css .menu, screens/moreactions.tsx', use: 'What the ⋯ button opens. Links first, then a line, then the dangerous one in red. With a single action, the button shows that action instead of ⋯.', width: 760, body: () => (
    <div style={{ display: 'flex', gap: 60, height: 260 }}>
      <div style={{ width: 264, display: 'flex', justifyContent: 'flex-end', alignItems: 'flex-start' }}><Opened of="[aria-haspopup]">{<MoreActions links={[{ label: 'Open the PR', short: 'PR', icon: ICON.pr, end: '#231', onClick: no }, { label: 'Open the session', short: 'Session', icon: ICON.session, sub: 'Retry failed checkouts', onClick: no }, { label: 'Open the ticket', short: 'Ticket', icon: ICON.tickets, disabled: true, onClick: no }]} last={{ label: 'Stop monitor', short: 'Stop', icon: ICON.stop, isDanger: true, onClick: no }} /> as never}</Opened></div>
      <div class="menu" role="menu" style={{ position: 'static', width: 240, alignSelf: 'flex-start' }}><span class="cap">Show</span><button type="button" class="menu-opt" role="menuitemradio" aria-checked="true">Everything</button><button type="button" class="menu-opt is-hover" role="menuitemradio" aria-checked="false">Only mine</button><button type="button" class="menu-opt" role="menuitemradio" aria-checked="false">Only failed</button></div>
    </div>) },
  toasts: { title: 'Toasts', from: 'main.tsx ToastNote, api.ts say()', use: 'One line at the bottom right that says what just happened. It stays for 5 seconds, longer while the pointer is on it, and a new one replaces the old one. One sentence has no full stop. Call say({ isOk, message }), or use act(), which shows the server’s answer.', cells: [
    cell('It worked', 'toast', <div class="toast" role="status">Pushed 2 commits to ENG-412-retry-checkouts</div>),
    cell('It didn’t', 'toast bad', <div class="toast bad" role="status">The push was refused: the branch moved on GitHub. Ask for a rebase.</div>),
    cell('With a way back', 'action', <div class="toast" role="status"><span>Todo removed</span><button type="button" class="text-link">Undo</button></div>),
    cell('With a link', 'links() finds URLs', <div class="toast" role="status">Opened <a href="https://github.com/acme/api/pull/231">acme/api#231</a></div>),
  ] },
  banners: { title: 'Banners', from: 'parts.tsx Banner, readerror.tsx ReadError', use: 'For a problem that lasts. It sits above the part it’s about, says what to do, and goes away by itself once it’s fixed. Red is broken, orange may be out of date, grey only tells you something. Across the whole window it is flat.', cells: [
    cell('It couldn’t be read', '<ReadError what why />', <ReadError isBare what="the board" why="Jira asked us to wait 30 seconds" />, 'Every failed read looks and reads like this, once, in the pane it belongs to.', true),
    cell('Something is wrong', '<Banner tone="danger" />', <div class="grow"><Banner tone={Tone.Danger}>The last push was cut off. Check GitHub before you try again.</Banner></div>, '', true),
    cell('Be careful', '<Banner tone="warn" />', <div class="grow"><Banner tone={Tone.Warn}>Claude stopped before it finished. What you see may be out of date.</Banner></div>, '', true),
    cell('Good to know', '<Banner />', <div class="grow"><Banner>You are looking at version 1. The current version is 2.1.</Banner></div>, '', true),
    cell('Across the window, with a button', '<Banner isFlat />', <div class="grow"><Banner tone={Tone.Warn} isFlat><span class="banner-row"><span class="grow">This window runs Dominus 0.5.0, but dominusd runs 0.4.0. Restart Dominus so both run the same version.</span><button type="button" class="b b-line">Restart Dominus</button></span></Banner></div>, '', true),
    cell('A host can’t be read', '<HostBanner h />', <div style={{ width: '100%' }}><HostBanner h={{ forge: 'gl', host: 'gitlab.acme.dev', at: Date.now(), isOk: false, why: 'login', err: 'not logged in' }} /></div>, '', true),
  ] },
  notices: { title: 'Notices', from: 'screens/updatenotice.tsx, screens/trust.tsx', use: 'A notice stays until you deal with it. The update notice sits above the toasts, and the trust notice sits inside the form it’s about.', cells: [
    cell('Update', '<UpdateNotice />', <UpdateNotice version="0.5.0" isInstalling={false} />),
    cell('Updating', 'isInstalling', <UpdateNotice version="0.5.0" isInstalling />),
    cell('Trust a repo', '<TrustNotice />', <TrustNotice folder="/home/dev/projects/billing" brings={[{ what: 'Hooks', file: '.claude/settings.json' }, { what: 'MCP servers', file: '.mcp.json' }]} />),
  ] },
  question: { title: 'Question', from: 'ui.tsx AskDialog, api.ts ask()', use: 'Asked before anything you can’t undo. The button says what it does, never OK or Yes. Call await ask(text, yes, isDanger, settingToTurnOff).', width: 620, body: () => <div style={{ height: 250 }}><AskDialog q={ask({ text: 'Stop monitor PR #231 pipeline? Retry failed checkouts and its other monitors keep running.', yes: 'Stop monitor', isDanger: true, skip: 'hub.askStopMonitor' })} /></div> },
}

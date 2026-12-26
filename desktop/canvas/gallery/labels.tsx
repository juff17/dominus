import { Empty, Hit, ICON, Icon, Ring } from '../../src/renderer/ui.tsx'
import { GlyphBox, LineCount, Pill, Tag } from '../../src/renderer/parts.tsx'
import { STATE, Tone } from '../../src/renderer/states.ts'
import { IconBox } from '../../src/renderer/screens/approval-parts.tsx'
import { KIND } from '../../src/renderer/screens/running-model.ts'
import { RoleTag } from '../../src/renderer/screens/roles.tsx'
import { AgentName } from '../../src/renderer/screens/board.tsx'
import { Wheel } from '../../src/renderer/screens/wheel.tsx'
import { statusOf } from '../../src/renderer/screens/wheel-model.ts'
import { type Story, cell } from './parts.tsx'
const tally = (o: Record<string, unknown>) => ({ passed: 0, failed: 0, running: 0, manual: 0, waiting: 0, canceled: 0, job: '', ...o }) as never
const a = (o: Record<string, unknown>) => ({ id: 'x', title: 'Retry failed checkouts', prs: [{ ref: '#231' }], tickets: ['ENG-412'], role: 'worker', ...o }) as never
const W = ({ t }: { t: Record<string, unknown> }) => { const s = statusOf(tally(t)); return <><Wheel tally={tally(t)} /><span style={{ color: s.color }}>{s.text}</span></> }
const Side = ({ tone, children }: { tone?: Tone; children: unknown }) => <div class="nav" style={{ height: 'auto', padding: 0, border: 0, overflow: 'visible', flexDirection: 'row' }}><Pill tone={tone}>{children as never}</Pill></div>
const shut = (tone: Tone, n: string) => <div class="nav shut" style={{ height: 'auto', width: 44, padding: 0, border: 0, overflow: 'visible' }}><span class="link item"><Icon d={ICON.monitors} /><span class="shut-count" data-tone={tone}>{n}</span></span></div>

export const labels: Record<string, Story> = {
  pills: { title: 'Pills and tags', from: 'parts.tsx Pill, Tag, LineCount', use: 'Two small labels. A pill is round and holds a count or a state. A tag has square corners and says what something is. Both take a tone, and stay grey without one.', cells: [
    cell('Count', '<Pill />', <><Pill>12</Pill><Pill tone={Tone.Warn}>2</Pill></>, 'Beside a heading or a tab. Grey, unless it counts what needs you.'),
    cell('State', '<Pill tone />', <><Pill tone={Tone.Ok}>Open</Pill><Pill tone={Tone.Merged}>Merged</Pill><Pill tone={Tone.Danger}>Closed</Pill><Pill>Draft · v2.1</Pill></>, 'Words use the interface font, numbers the code font.'),
    cell('Every tone', 'tone', <>{Object.values(Tone).map(t => <Pill key={t} tone={t}>{t}</Pill>)}</>),
    cell('Kind', '<Tag />', <>{Object.values(KIND).map(k => <Tag key={k}>{k}</Tag>)}<Tag>git</Tag><Tag>Feature</Tag></>, 'What a monitor watches, a folder holds or a todo asks for.'),
    cell('Role', '<RoleTag role />', <>{['new', 'worker', 'reviewer', 'tester', 'writer', 'todo', 'monitor'].map(r => <RoleTag key={r} role={r as never} />)}</>, 'What an agent was started for. Sits before its PR and ticket.'),
    cell('Tag with a tone', '<Tag tone />', <><Tag tone={Tone.Ok}>Added</Tag><Tag tone={Tone.Info}>Renamed</Tag><Tag tone={Tone.Danger}>Deleted</Tag></>, 'How a file changed.'),
    cell('Lines changed', '<LineCount add del />', <><LineCount add={56} del={27} /><LineCount add={4} del={0} /></>),
    cell('Search match', '<Hit text q />', <span><Hit text="Retry failed checkouts" q="check" /></span>),
  ] },
  badges: { title: 'Sidebar counts', from: 'screens/nav.tsx, parts.tsx Pill', use: 'Orange asks for you, pink is watching, sky is a note or a draft, grey only counts. The folded sidebar shows the same colors as small dots with a number.', cells: [
    cell('Needs you', '<Pill tone="warn" />', <Side tone={Tone.Warn}>▲ 2</Side>),
    cell('Watching', '<Pill tone="watch" />', <Side tone={Tone.Watch}>◉ 3</Side>),
    cell('Notes', '<Pill tone="note" />', <Side tone={Tone.Note}><Icon d={ICON.note} size={12} width={2.2} />1</Side>),
    cell('Plain count', '<Pill />', <Side>7</Side>),
    cell('Folded sidebar', 'shut-count', <>{shut(Tone.Warn, '2')}{shut(Tone.Watch, '3')}{shut(Tone.Note, '1')}</>),
  ] },
  agents: { title: 'Agent name', from: 'screens/board.tsx AgentName', use: 'The same two lines wherever an agent is named: its title, then its role, PR and ticket. The refs wrap one at a time when there’s no room.', cells: [
    cell('Role, PR and ticket', '<AgentName a />', <AgentName a={a({})} />),
    cell('GitLab', 'ref starts with !', <AgentName a={a({ title: 'Review ENG-398', role: 'reviewer', prs: [{ ref: '!128' }], tickets: ['ENG-398'] })} />),
    cell('Role only', 'no PR yet', <AgentName a={a({ title: 'Streaming tokenizer', role: 'new', prs: [], tickets: [] })} />),
    cell('No room', 'refs wrap', <div style={{ width: 150 }}><AgentName a={a({})} /></div>),
  ] },
  glyphs: { title: 'State box and context ring', from: 'parts.tsx GlyphBox, ui.tsx Ring', use: 'The box starts a card or a list row. The ring shows how much of its context window an agent has used.', cells: [
    cell('State box', '<GlyphBox look />', <>{Object.entries(STATE).map(([k, l]) => <GlyphBox key={k} look={l} />)}</>),
    cell('Big state box', '<GlyphBox look isBig />', <GlyphBox look={STATE.needs} isBig />, 'At the top of a pane.'),
    cell('Icon box', '<IconBox icon tone />', <><IconBox icon={ICON.stepUp} tone={Tone.Warn} /><IconBox icon={ICON.note} tone={Tone.Note} /><IconBox icon={ICON.clock} tone={Tone.Info} /></>, 'The same box with an icon, for approvals and notes.'),
    cell('Context ring', '<Ring pct />', <>{[4, 35, 62, 85, 100].map(p => <span key={p} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><Ring pct={p} /><span class="mono sub" style={{ fontSize: 'var(--text-xs)' }}>{p}%</span></span>)}</>),
    cell('Big ring', '<Ring size={72} stroke={6} />', <Ring pct={62} size={72} stroke={6} />),
  ] },
  wheel: { title: 'Pipeline wheel', from: 'screens/wheel.tsx, wheel-model.ts, pipe-status.tsx', use: 'The one look for a pipeline: PRs, monitors, the Hub and the Pipelines tab all use it. Each arc is a state, the number is passed out of all, and the text names the job that matters most.', cells: [
    cell('Passed', 'tally.passed', <W t={{ passed: 12 }} />),
    cell('Running', 'tally.running', <W t={{ passed: 7, running: 2, waiting: 3, job: 'unit' }} />, 'The blue arc fades in and out.'),
    cell('Failed', 'tally.failed', <W t={{ passed: 10, failed: 1, running: 1, job: 'lint' }} />),
    cell('Several failed', 'tally.failed > 1', <W t={{ passed: 8, failed: 3, waiting: 1, job: 'lint' }} />),
    cell('Waits for you', 'tally.manual', <W t={{ passed: 9, manual: 1, job: 'deploy staging' }} />),
    cell('Queued', 'tally.waiting', <W t={{ waiting: 12 }} />),
    cell('Canceled', 'tally.canceled', <W t={{ passed: 3, canceled: 9 }} />),
    cell('Everything at once', 'all six states', <W t={{ passed: 5, running: 1, failed: 1, manual: 1, canceled: 1, waiting: 2, job: 'lint' }} />, 'Failed wins, then waiting for you, then running.'),
  ] },
  notes: { title: 'Hints and empty states', from: 'ui.tsx Empty, app.css .sub, .key-hints', use: 'An empty part of the screen always says why it’s empty.', cells: [
    cell('Empty', '<Empty />', <div style={{ width: 440, background: 'var(--panel)', borderRadius: 'var(--radius-lg)' }}><Empty>Nothing needs you.</Empty></div>),
    cell('Empty part of a list', '<Empty isSmall />', <div style={{ width: 260 }}><Empty isSmall>No closed agents.</Empty></div>),
    cell('Loading', 'Reading the …', <Empty>Reading the board…</Empty>, 'Says what it reads. An error takes its place as a red banner.'),
    cell('Keys', 'key-hints > kbd', <span class="key-hints"><span><kbd>n</kbd> <kbd>p</kbd> next change</span><span><kbd>j</kbd> <kbd>k</kbd> next file</span></span>),
    cell('Second line', 'sub', <span class="sub" style={{ fontSize: 'var(--text-sm)' }}>The page the desktop app opens on</span>),
  ] },
}

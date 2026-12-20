import { Hit, ICON, Icon, NOTE, Ring, STATE, Empty } from '../../src/renderer/ui.tsx'
import { RoleTag } from '../../src/renderer/screens/roles.tsx'
import { AgentName } from '../../src/renderer/screens/board.tsx'
import { Wheel } from '../../src/renderer/screens/wheel.tsx'
import { statusOf } from '../../src/renderer/screens/wheel-model.ts'
import { type Story, cell } from './parts.tsx'
const tally = (o: Record<string, unknown>) => ({ passed: 0, failed: 0, running: 0, manual: 0, waiting: 0, canceled: 0, job: '', ...o }) as never
const a = (o: Record<string, unknown>) => ({ id: 'x', title: 'Retry failed checkouts', prs: [{ ref: '#231' }], tickets: ['ENG-412'], role: 'worker', ...o }) as never
const W = ({ t }: { t: Record<string, unknown> }) => { const s = statusOf(tally(t)); return <><Wheel tally={tally(t)} /><span style={{ color: s.color }}>{s.text}</span></> }
const badge = (bg: string, color: string, c: unknown) => <span class="badge" style={{ background: bg, color }}>{c as never}</span>

export const labels: Record<string, Story> = {
  pills: { title: 'Pills, chips and tags', from: 'app.css .pill, .chip, .kind', use: 'Small labels. Pick by meaning: a pill counts, a kind says what something is, a chip holds a value you could remove or copy.', cells: [
    cell('Count', 'pill', <><span class="pill">12</span>{(['needs', 'working', 'done', 'watching'] as const).map(k => <span key={k} class="pill" style={{ background: STATE[k].wash, color: STATE[k].color }}>2</span>)}</>, 'Beside a heading or a tab. Tint it with a state’s wash.'),
    cell('Kind', 'kind', <>{['PR', 'PIPE', 'LOGS'].map(k => <span key={k} class="kind">{k}</span>)}</>, 'What a monitor watches.'),
    cell('Role', '<RoleTag role />', <>{['new', 'worker', 'reviewer', 'tester', 'writer', 'todo', 'monitor'].map(r => <RoleTag key={r} role={r as never} />)}</>, 'What an agent was started for. Sits before its PR and ticket.'),
    cell('Value', 'chip', <><span class="chip">feature</span><span class="chip">follow-up</span></>),
    cell('Value you can remove', 'chip > chip-x', <span class="chip">gitlab.acme.dev<button type="button" class="chip-x" aria-label="Remove">×</button></span>, 'In list settings.'),
    cell('Folder tag', 'folder-tag', <span class="folder-tag">git</span>, 'In the folder picker.'),
    cell('Ticket column', 'ticket-column', <span class="ticket-column">In progress</span>, 'The ticket sheet’s header.'),
    cell('Search match', '<Hit text q />', <span><Hit text="Retry failed checkouts" q="check" /></span>),
  ] },
  badges: { title: 'Sidebar badges', from: 'screens/nav.tsx, app.css .badge', use: 'Peach asks for you, rose is watching, sky is a note, grey only counts. The folded sidebar shows the same colors as small dots with a number.', cells: [
    cell('Needs you', 'badge, peach', <div class="nav" style={{ height: 'auto', border: 0, overflow: 'visible' }}>{badge('rgba(255, 160, 77, 0.16)', 'var(--peach)', '▲ 2')}</div>),
    cell('Watching', 'badge, rose', <div class="nav" style={{ height: 'auto', border: 0, overflow: 'visible' }}>{badge('rgba(217, 139, 196, 0.16)', 'var(--rose)', '◉ 3')}</div>),
    cell('Notes', 'badge, NOTE', <div class="nav" style={{ height: 'auto', border: 0, overflow: 'visible' }}>{badge(NOTE.badge, NOTE.color, <span style={{ display: 'flex', alignItems: 'center', gap: 3 }}><Icon d={ICON.note} size={11} width={2.4} />1</span>)}</div>),
    cell('Plain count', 'badge, grey', <div class="nav" style={{ height: 'auto', border: 0, overflow: 'visible' }}>{badge('var(--surface0)', 'var(--subtext0)', 7)}</div>),
  ] },
  agents: { title: 'Agent name', from: 'screens/board.tsx AgentName', use: 'The same two lines wherever an agent is named: its title, then its role, PR and ticket. The refs wrap one at a time when there’s no room.', cells: [
    cell('Role, PR and ticket', '<AgentName a />', <AgentName a={a({})} />),
    cell('GitLab', 'ref starts with !', <AgentName a={a({ title: 'Review ENG-398', role: 'reviewer', prs: [{ ref: '!128' }], tickets: ['ENG-398'] })} />),
    cell('Role only', 'no PR yet', <AgentName a={a({ title: 'Streaming tokenizer', role: 'new', prs: [], tickets: [] })} />),
    cell('No room', 'refs wrap', <div style={{ width: 150 }}><AgentName a={a({})} /></div>),
  ] },
  glyphs: { title: 'State box and context ring', from: 'app.css .glyph-box, ui.tsx Ring', use: 'The box starts a card or a list row. The ring shows how much of its context window an agent has used.', cells: [
    cell('State box', 'glyph-box', <>{Object.entries(STATE).map(([k, s]) => <span key={k} class="glyph-box" title={s.name} style={{ background: s.wash, color: s.color }}>{s.glyph}</span>)}</>),
    cell('Context ring', '<Ring pct />', <>{[4, 35, 62, 85, 100].map(p => <span key={p} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><Ring pct={p} /><span class="mono sub" style={{ fontSize: 11 }}>{p}%</span></span>)}</>),
    cell('Big ring with a label', '<Ring size={72} stroke={6} label />', <Ring pct={62} size={72} stroke={6} label />),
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
  notes: { title: 'Hints and empty states', from: 'app.css .note, .empty, .lbl', use: 'An empty part of the screen always says why it’s empty.', cells: [
    cell('Empty', '<Empty />', <div style={{ width: 440, background: 'var(--mantle)', borderRadius: 12 }}><Empty>Nothing needs you.</Empty></div>),
    cell('Hint', 'note', <div class="note">Needs bubblewrap and socat, and on Ubuntu an AppArmor profile.</div>, 'Under a setting that needs something set up.'),
    cell('Second line', 'sub', <span class="sub" style={{ fontSize: 12 }}>The page the desktop app opens on</span>),
  ] },
}

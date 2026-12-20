import { GlyphBox, Pill } from '../../src/renderer/parts.tsx'
import { STATE, Tone } from '../../src/renderer/states.ts'
import { Thumbs } from '../../src/renderer/ui.tsx'
import { SideGroup } from '../../src/renderer/sidegroup.tsx'
import { ShowOlder } from '../../src/renderer/paging.tsx'
import { SplitPanes } from '../../src/renderer/split.tsx'
import { AgentName } from '../../src/renderer/screens/board.tsx'
import { TicketMarkdown } from '../../src/renderer/screens/draft-markdown.tsx'
import { type Story, cell } from './parts.tsx'
const no = () => {}
const ag = (o: Record<string, unknown>) => ({ id: 'x', title: 'Retry failed checkouts', prs: [{ ref: '#231' }], tickets: ['ENG-412'], role: 'worker', ...o }) as never
const items = ['Retry failed checkouts', 'Slow CSV export', 'Login cookie path', 'API docs for webhooks', 'Terraform drift'].map((t, i) => ({ id: String(i), t }))
const row = (x: { id: string; t: string }) => <button type="button" key={x.id} class="link side-row line" aria-current={x.id === '1' ? 'page' : undefined}>{x.t}</button>
const pic = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="144" height="108"><rect width="144" height="108" fill="#161818"/><rect x="10" y="12" width="60" height="8" fill="#d9e9e3"/><rect x="10" y="30" width="124" height="28" rx="4" fill="#262b2a"/><rect x="10" y="66" width="124" height="28" rx="4" fill="#262b2a"/></svg>')}`

const Doing = ({ isOver, isWide }: { isOver?: boolean; isWide?: boolean }) => <button type="button" class={`link card${isOver ? ' is-hover' : ''}`} style={isWide ? undefined : { width: 320 }}><AgentName a={ag({ title: 'Streaming tokenizer', role: 'new', prs: [], tickets: [] })} /><span class="mono ellipsis card-doing">Read(src/parse/tokenizer.ts)</span></button>

export const rows: Record<string, Story> = {
  cards: { title: 'Cards', from: 'app.css .card, .lane, .quote', use: 'A card is one thing you can open. It lights up under the pointer. Give it a tone only when it needs you or failed, and its line takes that color.', cells: [
    cell('Card', 'link card', <Doing />),
    cell('Hovered', 'link card:hover', <Doing isOver />),
    cell('Needs you', 'link card, data-tone="warn"', <button type="button" class="link card" data-tone={Tone.Warn} style={{ width: 320 }}><span class="card-head"><GlyphBox look={STATE.needs} /><span class="grow"><AgentName a={ag({})} /></span></span><span class="quote in-tone">Allow Bash(npm test -- checkout)?</span></button>),
    cell('Failed', 'card, data-tone="danger"', <div class="card" data-tone={Tone.Danger} style={{ width: 320 }}>Jira refused the ticket</div>),
    cell('Small', 'link card small', <button type="button" class="link card small" style={{ width: 220 }}><span style={{ fontWeight: 600 }}>Slow CSV export</span><span class="mono sub ellipsis" style={{ fontSize: 'var(--text-xs)' }}>Stream the file, or page it?</span></button>, 'In the Hub’s widgets.'),
    cell('What it said', 'quote', <div class="quote" style={{ width: 320 }}>The retry is in place.</div>, 'A command or a line from an agent.'),
    cell('Lane', 'lane', <section class="lane" style={{ width: 340 }}><h2><span class="in-tone" data-tone={Tone.Info}>{STATE.working.glyph} {STATE.working.name}</span><Pill>1</Pill></h2><Doing isWide /></section>, 'A column of cards on the Board and in Tickets.'),
  ] },
  sideLists: { title: 'Side list', from: 'sidegroup.tsx SideGroup, paging.tsx ShowOlder', use: 'The list down the left of Sessions. Groups fold, long ones show the first few, and the app remembers what you folded. The open row is lit.', cells: [
    cell('Open group', '<SideGroup tone />', <div style={{ width: 260 }}><SideGroup id="g1" name="Needs you" tone={Tone.Warn} rows={items.slice(0, 3)} isSearching={false} first={5}>{row}</SideGroup></div>),
    cell('Long group', 'first={3}', <div style={{ width: 260 }}><SideGroup id="g2" name="Done" tone={Tone.Ok} rows={items} isSearching={false} first={3}>{row}</SideGroup></div>),
    cell('Folded', 'isShutAtFirst', <div style={{ width: 260 }}><SideGroup id="g3" name="Idle" tone={Tone.Quiet} rows={items.slice(0, 2)} isSearching={false} isShutAtFirst first={5}>{row}</SideGroup></div>),
    cell('Empty', 'empty="…"', <div style={{ width: 260 }}><SideGroup id="g4" name="Past" tone={Tone.Quiet} rows={[]} isSearching={false} empty="No closed agents." first={5}>{row}</SideGroup></div>),
    cell('Show older', '<ShowOlder />', <><ShowOlder older={{ loaded: 1, isLoading: true, hasFailed: false, load: no }} /><ShowOlder older={{ loaded: 1, isLoading: false, hasFailed: true, load: no }} /></>, 'While it loads, and after it failed.'),
  ] },
  table: { title: 'Table', from: 'app.css table.grid', use: 'For rows with the same facts each: PRs, the Board’s list, approval history.', width: 1000, body: () => (
    <div style={{ borderRadius: 'var(--radius-lg)', background: 'var(--panel)', overflow: 'hidden' }}><table class="grid"><thead><tr><th>State</th><th>Agent</th><th>Doing</th><th>Since</th></tr></thead><tbody>
      {([['needs', 'Slow CSV export', 'Stream the file, or page it?', '2h'], ['working', 'Streaming tokenizer', 'Read(src/parse/tokenizer.ts)', '1m'], ['done', 'Login cookie path', 'Fixed: the session cookie had the wrong path.', '1h']] as const).map(([s, t, d, g], i) => <tr key={t} class={i === 1 ? 'is-hover' : ''}><td style={{ color: STATE[s].color, fontWeight: 600 }}>{STATE[s].glyph} {STATE[s].name}</td><td style={{ fontWeight: 600 }}>{t}</td><td class="mono" style={{ fontSize: 'var(--text-sm)' }}>{d}</td><td><span class="age">{g}</span></td></tr>)}
    </tbody></table></div>) },
  split: { title: 'Split panes', from: 'split.tsx SplitPanes', use: 'Two panes that share a column. Drag the grip, or use the arrow keys. Either one folds to a bar.', width: 820, body: () => (
    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 24 }}>{(['none', 'bottom'] as const).map(f => <div key={f} style={{ height: 360, display: 'flex' }}><SplitPanes id={`g-${f}`} top={{ name: 'Events', body: <div class="split-text">12:04 unit passed{'\n'}12:06 desktop passed</div> }} bottom={{ name: 'Chat', body: <div class="split-text">Nothing needs you.</div> }} fold={f as never} onFold={no} {...({ start: 0.5 } as object)} /></div>)}</div>) },
  images: { title: 'Pasted images', from: 'ui.tsx Thumbs', use: 'Images you paste into a task, a todo or a ticket. Click one to see it whole.', cells: [cell('Thumbnails', '<Thumbs />', <Thumbs images={[{ n: 1, path: '/x/export.png', url: pic }, { n: 2, path: '/x/error.png', url: pic }]} remove={no} />)] },
  text: { title: 'Formatted text', from: 'screens/draft-markdown.tsx, app.css .md', use: 'Comments, tickets, release notes and drafts all go through the same component.', width: 760, body: () => (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}><TicketMarkdown label="Ticket" body={'## Why\nCheckouts fail when the payment API answers **502**.\n\n- Retry up to `3` times\n- Wait longer each time\n\n> Partners share one key, so limit per tenant.\n\n```\nnpm test -- checkout\n```\n\n| Try | Wait |\n| --- | --- |\n| 1 | 1 s |\n| 2 | 4 s |'} /></div>) },
}

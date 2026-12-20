import { STATE, Thumbs } from '../../src/renderer/ui.tsx'
import { SideGroup } from '../../src/renderer/sidegroup.tsx'
import { ShowOlder } from '../../src/renderer/paging.tsx'
import { SplitPanes } from '../../src/renderer/split.tsx'
import { AgentName } from '../../src/renderer/screens/board.tsx'
import { TicketMarkdown } from '../../src/renderer/screens/draft-markdown.tsx'
import { type Story, cell } from './parts.tsx'
const no = () => {}
const ag = (o: Record<string, unknown>) => ({ id: 'x', title: 'Retry failed checkouts', prs: [{ ref: '#231' }], tickets: ['ENG-412'], role: 'worker', ...o }) as never
const items = ['Retry failed checkouts', 'Slow CSV export', 'Login cookie path', 'API docs for webhooks', 'Terraform drift'].map((t, i) => ({ id: String(i), t }))
const row = (x: { id: string; t: string }) => <button type="button" key={x.id} class="link row" style={{ padding: '6px 8px', borderRadius: 7, background: x.id === '1' ? '#1f2625' : undefined }}>{x.t}</button>
const pic = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="144" height="108"><rect width="144" height="108" fill="#161818"/><rect x="10" y="12" width="60" height="8" fill="#d9e9e3"/><rect x="10" y="30" width="124" height="28" rx="4" fill="#262b2a"/><rect x="10" y="66" width="124" height="28" rx="4" fill="#262b2a"/></svg>')}`

export const rows: Record<string, Story> = {
  cards: { title: 'Cards', from: 'app.css .card, .lane, .quote', use: 'A card is one thing you can open. Its line turns patina on hover. Only a card that needs you gets a peach line.', cells: [
    cell('Card', 'link card', <button type="button" class="link card" style={{ width: 320, gap: 5 }}><AgentName a={ag({ title: 'Streaming tokenizer', role: 'new', prs: [], tickets: [] })} /><span class="mono ellipsis" style={{ fontSize: 11.5, color: 'var(--blue)' }}>Read(src/parse/tokenizer.ts)</span></button>),
    cell('Hovered', 'card:hover', <button type="button" class="link card is-hover" style={{ width: 320, gap: 5 }}><AgentName a={ag({ title: 'Streaming tokenizer', role: 'new', prs: [], tickets: [] })} /><span class="mono ellipsis" style={{ fontSize: 11.5, color: 'var(--blue)' }}>Read(src/parse/tokenizer.ts)</span></button>),
    cell('Needs you', 'card, peach line', <button type="button" class="link card" style={{ width: 320, borderColor: 'rgba(255, 160, 77, 0.45)' }}><div style={{ display: 'flex', alignItems: 'center', gap: 9 }}><span class="glyph-box" style={{ background: STATE.needs.wash, color: STATE.needs.color }}>▲</span><AgentName a={ag({})} /></div><div class="quote" style={{ color: 'var(--peach)' }}>Allow Bash(npm test -- checkout)?</div></button>),
    cell('What it said', 'quote', <div class="quote" style={{ width: 320 }}>The retry is in place.</div>, 'A command or a line from an agent.'),
    cell('Lane', 'lane', <section class="lane" style={{ width: 340 }}><h2 style={{ color: 'var(--blue)' }}><span>✻ Working</span><span class="pill" style={{ background: STATE.working.wash }}>1</span></h2><button type="button" class="link card" style={{ gap: 5 }}><AgentName a={ag({ title: 'Streaming tokenizer', role: 'new', prs: [], tickets: [] })} /></button></section>, 'A column of cards on the Board and in Tickets.'),
  ] },
  sideLists: { title: 'Side list', from: 'sidegroup.tsx SideGroup, paging.tsx ShowOlder', use: 'The list down the left of Sessions, Monitors and Approvals. Groups fold, long ones show the first few, and the app remembers what you folded.', cells: [
    cell('Open group', '<SideGroup />', <div style={{ width: 260 }}><SideGroup id="g1" name="NEEDS YOU" color="var(--peach)" rows={items.slice(0, 3)} isSearching={false} first={5}>{row}</SideGroup></div>),
    cell('Long group', 'first={3}', <div style={{ width: 260 }}><SideGroup id="g2" name="DONE" color="var(--green)" rows={items} isSearching={false} first={3}>{row}</SideGroup></div>),
    cell('Folded', 'isShutAtFirst', <div style={{ width: 260 }}><SideGroup id="g3" name="IDLE" color="var(--subtext0)" rows={items.slice(0, 2)} isSearching={false} isShutAtFirst first={5}>{row}</SideGroup></div>),
    cell('Empty', 'empty="…"', <div style={{ width: 260 }}><SideGroup id="g4" name="CLOSED" color="var(--subtext0)" rows={[]} isSearching={false} empty="No closed agents." first={5}>{row}</SideGroup></div>),
    cell('Show older', '<ShowOlder />', <><ShowOlder older={{ loaded: 1, isLoading: true, hasFailed: false, load: no }} /><ShowOlder older={{ loaded: 1, isLoading: false, hasFailed: true, load: no }} /></>, 'While it loads, and after it failed.'),
  ] },
  table: { title: 'Table', from: 'app.css table.grid', use: 'For rows with the same facts each: PRs, the Board’s list, approval history.', width: 1000, body: () => (
    <div style={{ borderRadius: 12, background: 'var(--mantle)', overflow: 'hidden' }}><table class="grid"><thead><tr><th>State</th><th>Agent</th><th>Doing</th><th>Since</th></tr></thead><tbody>
      {([['needs', 'Slow CSV export', 'Stream the file, or page it?', '2h'], ['working', 'Streaming tokenizer', 'Read(src/parse/tokenizer.ts)', '1m'], ['done', 'Login cookie path', 'Fixed: the session cookie had the wrong path.', '1h']] as const).map(([s, t, d, g], i) => <tr key={t} class={i === 1 ? 'is-hover' : ''}><td style={{ color: STATE[s].color, fontWeight: 600 }}>{STATE[s].glyph} {STATE[s].name}</td><td style={{ fontWeight: 600 }}>{t}</td><td class="mono" style={{ fontSize: 12 }}>{d}</td><td class="sub">{g}</td></tr>)}
    </tbody></table></div>) },
  split: { title: 'Split panes', from: 'split.tsx SplitPanes', use: 'Two panes that share a column. Drag the grip, or use the arrow keys. Either one folds to a bar.', width: 820, body: () => (
    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 24 }}>{(['none', 'bottom'] as const).map(f => <div key={f} style={{ height: 360, display: 'flex' }}><SplitPanes id={`g-${f}`} top={{ name: 'Events', body: <div class="split-text">12:04 unit passed{'\n'}12:06 desktop passed</div> }} bottom={{ name: 'Chat', body: <div class="split-text">Nothing needs you.</div> }} fold={f as never} onFold={no} {...({ start: 0.5 } as object)} /></div>)}</div>) },
  images: { title: 'Pasted images', from: 'ui.tsx Thumbs', use: 'Images you paste into a task, a todo or a ticket. Click one to see it whole.', cells: [cell('Thumbnails', '<Thumbs />', <Thumbs images={[{ n: 1, path: '/x/export.png', url: pic }, { n: 2, path: '/x/error.png', url: pic }]} remove={no} />)] },
  text: { title: 'Formatted text', from: 'screens/draft-markdown.tsx, app.css .md', use: 'Comments, tickets, release notes and drafts all go through the same component.', width: 760, body: () => (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}><TicketMarkdown label="Ticket" body={'## Why\nCheckouts fail when the payment API answers **502**.\n\n- Retry up to `3` times\n- Wait longer each time\n\n> Partners share one key, so limit per tenant.\n\n```\nnpm test -- checkout\n```\n\n| Try | Wait |\n| --- | --- |\n| 1 | 1 s |\n| 2 | 4 s |'} /></div>) },
}

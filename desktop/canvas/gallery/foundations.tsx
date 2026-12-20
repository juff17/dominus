import { GEAR, artPath } from '../../src/gear.ts'
import { ICON, Icon, STATE } from '../../src/renderer/ui.tsx'
import { Mark, FieldIcon } from '../../src/renderer/screens/automation-art.tsx'
import hljs from 'highlight.js/lib/core'
import ts from 'highlight.js/lib/languages/typescript'
import { SCHEMES } from '../../src/renderer/codecolors.ts'
import { showCodeColors } from '../../src/renderer/codethemes.ts'
import { type Story, cell } from './parts.tsx'

const hex = (v: string) => getComputedStyle(document.documentElement).getPropertyValue(v).trim()
const Swatch = ({ v, use }: { v: string; use: string }) => (
  <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
    <span style={{ width: 54, height: 40, flexShrink: 0, borderRadius: 8, background: `var(${v})`, border: '1px solid var(--surface1)' }} />
    <span style={{ minWidth: 0 }}>
      <span class="mono" style={{ fontSize: 12.5, fontWeight: 600 }}>{v}</span> <span class="mono sub" style={{ fontSize: 11.5 }}>{hex(v)}</span>
      <span class="sub" style={{ display: 'block', fontSize: 12, lineHeight: '17px' }}>{use}</span>
    </span>
  </div>
)
const Grid = ({ rows }: { rows: [string, string][] }) => <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '14px 28px' }}>{rows.map(([v, use]) => <Swatch key={v} v={v} use={use} />)}</div>

const T = ({ s, children }: { s: Record<string, string | number>; children: string }) => <span style={s}>{children}</span>
const tile = (d: string, name: string) => (
  <div key={name} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8, padding: '14px 4px 10px', borderRadius: 10, background: 'var(--mantle)', border: '1px solid var(--surface0)' }}>
    <Icon d={d} size={22} />
    <span class="mono sub" style={{ fontSize: 11 }}>{name}</span>
  </div>
)

hljs.registerLanguage('typescript', ts)
const CODE = `import { wait } from './time.ts'
// Wait longer after each failed try.
export async function retry<T>(run: () => Promise<T>, tries = 3): Promise<T> {
  for (let n = 1; ; n++) {
    try {
      return await run()
    } catch (err) {
      if (n === tries || !/^5\\d\\d$/.test(String(err))) throw err
      await wait(2 ** n * 500)
    }
  }
}`
const NAMES: Record<string, string> = { dominus: 'Dominus', 'github-dark': 'GitHub Dark', 'github-dark-dimmed': 'GitHub Dark Dimmed', 'one-dark': 'One Dark', 'vs-dark': 'VS Code Dark+', monokai: 'Monokai', dracula: 'Dracula', nord: 'Nord', 'tokyo-night': 'Tokyo Night', 'gruvbox-dark': 'Gruvbox Dark', 'solarized-dark': 'Solarized Dark' }
function CodeThemes() {
  showCodeColors('dominus')
  const css = document.getElementById('code-colors')?.textContent ?? ''
  const html = hljs.highlight(CODE, { language: 'typescript' }).value
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 18 }}>
      <style>{css}</style>
      {['dominus', ...Object.keys(SCHEMES)].map(k => (
        <div key={k} data-code={k} style={{ borderRadius: 10, border: '1px solid var(--surface0)', background: 'var(--crust)', overflow: 'hidden' }}>
          <div style={{ padding: '8px 12px', background: 'var(--mantle)', borderBottom: '1px solid #1d2120' }}><b style={{ fontWeight: 600 }}>{NAMES[k]}</b> <span class="mono sub" style={{ fontSize: 11.5 }}>{k}</span></div>
          <div class="cd-scroll" style={{ padding: '8px 12px' }}><div class="cd-t" dangerouslySetInnerHTML={{ __html: html }} /></div>
        </div>
      ))}
    </div>
  )
}

export const foundations: Record<string, Story> = {
  surfaces: { title: 'Surfaces and text', from: 'theme.css', use: 'Grays with a little green in them, from near black up to the raised surface, then the text colors. Darker means further back: the title bar is crust, the sidebar is mantle, the page is base, and anything raised is surface0.', body: () => <Grid rows={[['--crust', 'Title bar, fields, code and terminals'], ['--mantle', 'Sidebar, lanes, menus, dialog footers'], ['--base', 'Page, cards and dialogs'], ['--surface0', 'Raised: hover, toasts, chips, the line around cards'], ['--surface1', 'Lines around buttons, menus and dialogs'], ['--surface2', 'Grips, dashed lines, queued checks'], ['--overlay0', 'Radio rings, off answers'], ['--overlay1', 'Muted text and stopped agents'], ['--overlay2', 'Sidebar icons and small headings'], ['--subtext0', 'Second line, labels and hints'], ['--subtext1', 'Body text one step down from the title'], ['--text', 'Titles and main text']]} /> },
  accents: { title: 'Accent colors', from: 'theme.css', use: 'Patina is the one brand accent: main buttons, focus, the selected tab, links. The others each stand for a state, so don’t use one as decoration.', body: () => <Grid rows={[['--patina', 'Main action, focus ring, selection, links'], ['--peach', 'Needs you: approvals, questions, warnings, manual jobs'], ['--blue', 'Working and running, links in toasts'], ['--green', 'Done and passed'], ['--red', 'Failed, and anything that can’t be undone'], ['--rose', 'Watching: monitors and log watchers'], ['--sky', 'Notes from agents'], ['--yellow', 'The matched part of a search, types in code'], ['--mauve', 'Keywords in code, faces of people'], ['--sapphire', 'Attributes in code'], ['--pink', 'Regular expressions in code, faces of people']]} /> },
  roles: { title: 'Named roles', from: 'theme.css', use: 'The same colors under the name of the job they do.', body: () => <Grid rows={[['--accent', 'patina'], ['--accent-ink', 'Text on patina'], ['--bg', 'base'], ['--panel', 'mantle'], ['--sunken', 'crust'], ['--raised', 'surface0'], ['--border', 'surface1'], ['--muted', 'overlay1'], ['--sub', 'subtext0'], ['--fg', 'text'], ['--link', 'patina'], ['--danger', 'red'], ['--chip', 'surface0'], ['--chip-text', 'subtext0'], ['--state-needs', 'peach'], ['--state-working', 'blue'], ['--state-done', 'green'], ['--state-idle', 'subtext0'], ['--state-watching', 'rose'], ['--state-broke', 'red']]} /> },
  states: { title: 'States', from: 'ui.tsx STATE', use: 'Each state has a glyph, a color, a wash behind it and a name. The glyph is always there, so the state never depends on color alone.', cells: Object.entries(STATE).map(([k, s]) => cell(s.name, `STATE.${k}`, <><span class="glyph-box" style={{ background: s.wash, color: s.color }}>{s.glyph}</span><span style={{ color: s.color, fontWeight: 600 }}>{s.glyph} {s.name}</span><span class="pill" style={{ background: s.wash, color: s.color }}>3</span></>)) },
  type: { title: 'Type', from: 'app.css, theme.css', use: 'One family for the interface and one for code, refs, paths and counts. The interface stack starts with Inter and falls back to Noto Sans. The app ships neither, so it uses what the computer has.', cells: [
    cell('Page title', 'h1 · 700 20/28 ui', <T s={{ fontSize: 20, lineHeight: '28px', fontWeight: 700 }}>Approvals</T>),
    cell('Panel title', 'h2 · 700 17/24 ui', <T s={{ fontSize: 17, lineHeight: '24px', fontWeight: 700 }}>Start a Reviewer</T>),
    cell('Dialog title', 'dialog h2 · 700 16 ui', <T s={{ fontSize: 16, fontWeight: 700 }}>New agent</T>),
    cell('Body', '400 13/18 ui', <T s={{}}>The retry is in place. Next: run the checkout tests.</T>, 'The default. Everything inherits it.'),
    cell('Body, strong', '600 13/18 ui', <T s={{ fontWeight: 600 }}>Retry failed checkouts</T>, 'Names of agents, tickets and rows.'),
    cell('Button', '600 12 ui', <T s={{ fontSize: 12, fontWeight: 600 }}>Approve push</T>),
    cell('Label', '.lbl · 500 12 ui', <span class="lbl">Runs in</span>),
    cell('Second line', '.sub · 400 12 or 11.5 ui', <span class="sub" style={{ fontSize: 11.5 }}>permission · 52m</span>),
    cell('Group heading', '600 11 ui, +0.06em', <T s={{ fontSize: 11, fontWeight: 600, letterSpacing: '.06em', color: 'var(--subtext0)' }}>NEEDS YOU</T>, 'The only capitals in the app: sidebar groups and session groups.'),
    cell('Code and commands', '.mono · 12/17', <span class="mono" style={{ fontSize: 12 }}>npm test -- checkout</span>),
    cell('Refs and counts', '.mono · 600 11', <span class="mono" style={{ fontSize: 11, fontWeight: 600 }}>#231  ENG-412  7/12</span>),
    cell('Terminal', '12.5 mono, line height 1.2', <span class="mono" style={{ fontSize: 12.5, lineHeight: 1.2 }}>● Read(src/parse/tokenizer.ts)</span>),
  ] },
  shape: { title: 'Corners, space and shadow', from: 'app.css', use: 'The sizes the app really uses, most used first. Pick from these before adding a new one.', cells: [
    cell('Corners', 'border-radius', [['6', 'small buttons, chips'], ['7', 'buttons, rows'], ['8', 'fields, sidebar items'], ['10', 'cards, menus, panes'], ['12', 'lanes, strips'], ['14', 'dialogs'], ['999', 'pills, kinds']].map(([r, u]) => <div key={r} style={{ textAlign: 'center', width: 78 }}><div style={{ height: 44, borderRadius: Number(r), background: 'var(--surface0)', border: '1px solid var(--surface1)' }} /><div class="mono" style={{ fontSize: 11.5, marginTop: 6 }}>{r}</div><div class="sub" style={{ fontSize: 11, lineHeight: '14px' }}>{u}</div></div>), '', true),
    cell('Space', 'gap and padding', ['2', '4', '6', '8', '10', '12', '14', '18', '22'].map(g => <div key={g} style={{ textAlign: 'center' }}><div style={{ width: Number(g) * 2, height: 28, margin: '0 auto', background: 'var(--patina)', borderRadius: 2 }} /><div class="mono" style={{ fontSize: 11.5, marginTop: 6, width: 44 }}>{g}</div></div>), '8 between things in a row, 14 between blocks, 18 and 22 around a page. Drawn at twice the size.', true),
    cell('Toast and hover card', '0 14px 36px rgba(0, 0, 0, .5)', <div style={{ width: 200, height: 54, borderRadius: 10, background: 'var(--surface0)', border: '1px solid var(--surface1)', boxShadow: '0 14px 36px rgba(0, 0, 0, .5)' }} />),
    cell('Menu', '0 14px 34px rgba(0, 0, 0, .5)', <div style={{ width: 200, height: 54, borderRadius: 10, background: 'var(--mantle)', border: '1px solid var(--surface1)', boxShadow: '0 14px 34px rgba(0, 0, 0, .5)' }} />),
    cell('Dialog', '0 30px 80px rgba(0, 0, 0, .6)', <div style={{ width: 200, height: 54, borderRadius: 14, background: 'var(--base)', border: '1px solid var(--surface1)', boxShadow: '0 30px 80px rgba(0, 0, 0, .6)' }} />),
    cell('Focus', ':focus-visible · 2px solid patina, inset', <span class="b b-line" style={{ outline: '2px solid var(--patina)', outlineOffset: -2 }}>Focused</span>),
  ] },
  icons: { title: 'Icons', from: 'ui.tsx ICON', use: 'Line icons on a 24 grid, 1.8 wide with round ends, drawn in the color of the text around them. Use <Icon d={ICON.name} size={14} width={2} /> and look here before drawing a new one.', body: () => <div style={{ display: 'grid', gridTemplateColumns: 'repeat(9, minmax(0, 1fr))', gap: 10 }}>{Object.entries(ICON).map(([k, d]) => tile(d, k))}</div> },
  marks: { title: 'Logo and small marks', from: 'gear.ts, screens/automation-art.tsx', use: 'The gear is the app’s only logo. The small marks stand for an automation’s answer, and the field icons sit beside its settings.', cells: [
    cell('Gear', 'artPath(GEAR)', [40, 28, 16].map(n => <svg key={n} width={n} height={n} viewBox="-2 -2 28 28" aria-hidden="true" style={{ fill: 'var(--patina)' }}><path d={artPath(GEAR)} /></svg>), 'Sidebar, tray and app icon.'),
    ...(['off', 'ask', 'agent', 'auto', 'on'] as const).map(a => cell({ off: 'Off', ask: 'Ask me', agent: 'Agent decides', auto: 'Automatic', on: 'On' }[a], `<Mark answer="${a}" />`, <span class="auto-answer" data-answer={a} style={{ width: 'auto' }}><Mark answer={a} />{{ off: 'Off', ask: 'Ask me', agent: 'Agent decides', auto: 'Automatic', on: 'On' }[a]}</span>)),
    cell('Field icons', '<FieldIcon id="…" />', ['age', 'how', 'may', 'env'].map(i => <span key={i} class="sub" style={{ display: 'inline-flex', gap: 7, alignItems: 'center' }}><FieldIcon id={i} /><span class="mono" style={{ fontSize: 11.5 }}>{i}</span></span>)),
  ] },
  codeThemes: { title: 'Code colors', from: 'app.css [data-code], codethemes.ts, highlight.js', use: 'The eleven themes of Settings, General, Code colors. Dominus is the default and lives in app.css. The others come from highlight.js without their backgrounds, so added and removed lines keep their color.', width: 1120, body: () => <CodeThemes /> },
}

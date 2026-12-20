import theme from '../../../theme/verdigris.json'
import { GEAR, artPath } from '../../src/gear.ts'
import { ICON, Icon } from '../../src/renderer/ui.tsx'
import { GlyphBox, Pill } from '../../src/renderer/parts.tsx'
import { STATE, Tone } from '../../src/renderer/states.ts'
import { Mark, FieldIcon } from '../../src/renderer/screens/automation-art.tsx'
import hljs from 'highlight.js/lib/core'
import ts from 'highlight.js/lib/languages/typescript'
import { SCHEMES } from '../../src/renderer/codecolors.ts'
import { showCodeColors } from '../../src/renderer/codethemes.ts'
import { type Story, cell } from './parts.tsx'

const kebab = (s: string) => s.replace(/[A-Z]/g, c => `-${c.toLowerCase()}`)
const roles = theme.roles as Record<string, string>
const palette = theme.palette as Record<string, string>
const hexOf = (role: string): string => palette[roles[role]] ?? (theme.shades as Record<string, string>)[role]
const namedIn = (role: string): string => (roles[role] ? `${roles[role]} ${hexOf(role)}` : hexOf(role))

export const ROLE_USE: Record<string, string> = {
  accent: 'Main action, focus ring, the picked thing, links',
  accentInk: 'Text on a filled button',
  bg: 'Page, cards and dialogs',
  panel: 'Sidebar, lanes, menus, dialog footers',
  sunken: 'Title bar, fields, code and terminals',
  raised: 'Toasts, pills, tags, the line around cards',
  border: 'Lines around buttons, menus and dialogs',
  borderStrong: 'Grips, dashed lines, queued checks',
  hairline: 'The thin line between parts of a pane',
  hover: 'A row or a card under the pointer',
  selected: 'The row that is open',
  fg: 'Titles and main text',
  soft: 'Body text one step down from the title',
  sub: 'Second line, labels and hints',
  dim: 'Sidebar icons and debug lines',
  muted: 'Text that can be missed',
  faint: 'Radio rings, disabled text, info lines',
  danger: 'Failed, and anything that can’t be undone',
  warn: 'Needs you: approvals, questions, manual jobs',
  caution: 'Behind, changes asked, the matched part of a search',
  ok: 'Done and passed',
  info: 'Working and running',
  watch: 'Watching: monitors and log watchers',
  note: 'Notes and drafts from agents',
  merged: 'Merged pull requests',
}
const PALETTE_USE: Record<string, string> = { sapphire: 'Attributes in code', pink: 'Regular expressions in code, a pod in the logs' }

const Swatch = ({ v, code, use }: { v: string; code: string; use: string }) => (
  <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
    <span style={{ width: 54, height: 40, flexShrink: 0, borderRadius: 'var(--radius-md)', background: `var(${v})`, border: '1px solid var(--border)' }} />
    <span style={{ minWidth: 0 }}>
      <span class="mono" style={{ fontSize: 'var(--text-sm)', fontWeight: 600 }}>{v}</span> <span class="mono sub" style={{ fontSize: 'var(--text-xs)' }}>{code}</span>
      <span class="sub" style={{ display: 'block', fontSize: 'var(--text-sm)', lineHeight: '17px' }}>{use}</span>
    </span>
  </div>
)
const Grid = ({ names }: { names: string[] }) => <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '14px 28px' }}>{names.map(n => <Swatch key={n} v={`--${kebab(n)}`} code={namedIn(n)} use={ROLE_USE[n]} />)}</div>
const SURFACES = ['sunken', 'panel', 'bg', 'raised', 'border', 'borderStrong', 'hairline', 'hover', 'selected', 'accentInk', 'fg', 'soft', 'sub', 'dim', 'muted', 'faint']

const Tint = ({ name }: { name: string }) => (
  <div style={{ display: 'grid', gridTemplateColumns: '110px repeat(4, minmax(0, 1fr))', gap: 10, alignItems: 'center' }}>
    <span class="mono" style={{ fontSize: 'var(--text-sm)', fontWeight: 600, color: `var(--${name})` }}>{name}</span>
    {['', '-wash', '-fill', '-line'].map(t => <span key={t} style={{ height: 34, borderRadius: 'var(--radius-md)', background: t === '-line' ? 'transparent' : `var(--${name}${t})`, border: `1px solid var(--${name}${t === '' ? '' : '-line'})` }} />)}
  </div>
)

const TYPE_USE: Record<string, [string, string]> = {
  '2xl': ['Approvals', 'The title of a page. Bold.'],
  xl: ['Retry failed checkouts', 'The title of a pane, a session or a ticket. Bold.'],
  lg: ['New agent', 'The title of a dialog, a group of settings, the app’s name.'],
  md: ['The retry is in place. Next: run the checkout tests.', 'Everything, unless it says otherwise. Names of rows are 600.'],
  sm: ['permission · 52m', 'Buttons, fields, labels, second lines, commands.'],
  xs: ['NEEDS YOU · #231 · 7/12 · 3m', 'Group headings, pills, tags, refs and ages.'],
}
const RADIUS_USE: Record<string, string> = { xs: 'tiny marks', sm: 'tags, small buttons', md: 'buttons, fields, rows', lg: 'cards, menus, dialogs', pill: 'pills, switches' }
const SHADOW_USE: Record<string, string> = { menu: 'Menus, toasts and the hover card', drawer: 'A panel that slides in from the right', dialog: 'Dialogs and questions' }

const tile = (d: string, name: string) => (
  <div key={name} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8, padding: '14px 4px 10px', borderRadius: 'var(--radius-md)', background: 'var(--panel)', border: '1px solid var(--raised)' }}>
    <Icon d={d} size={22} />
    <span class="mono sub" style={{ fontSize: 'var(--text-xs)' }}>{name}</span>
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
        <div key={k} data-code={k} style={{ borderRadius: 'var(--radius-lg)', border: '1px solid var(--raised)', background: 'var(--sunken)', overflow: 'hidden' }}>
          <div style={{ padding: '8px 12px', background: 'var(--panel)', borderBottom: '1px solid var(--hairline)' }}><b style={{ fontWeight: 600 }}>{NAMES[k]}</b> <span class="mono sub" style={{ fontSize: 'var(--text-xs)' }}>{k}</span></div>
          <div class="cd-scroll" style={{ padding: '8px 12px' }}><div class="cd-t" dangerouslySetInnerHTML={{ __html: html }} /></div>
        </div>
      ))}
    </div>
  )
}

export const foundations: Record<string, Story> = {
  surfaces: { title: 'Surfaces and text', from: 'theme/verdigris.json · roles, shades', use: 'Use a color by the name of its job, never its hex and never its palette name. Darker means further back: the title bar is sunken, the sidebar is a panel, the page is the background, and pills and toasts are raised.', body: () => <Grid names={SURFACES} /> },
  accents: { title: 'Accent and tones', from: 'theme/verdigris.json · roles', use: 'The accent is the one main color. Change it in the theme file and the whole app follows. Every other tone stands for a state, so don’t use one as decoration.', body: () => <Grid names={Object.keys(roles).filter(r => !SURFACES.includes(r))} /> },
  tints: { title: 'Tints', from: 'theme/verdigris.json · tinted, tints, soft', use: `Each tone comes in three tints, mixed from the tone itself: a wash (${theme.tints.wash}) behind a banner, a fill (${theme.tints.fill}) behind a pill or a glyph, and a line (${theme.tints.line}) around a card. Put data-tone on a part and it picks the right one. Caution has no data-tone: use its variables.`, body: () => (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div class="mono sub" style={{ display: 'grid', gridTemplateColumns: '110px repeat(4, minmax(0, 1fr))', gap: 10, fontSize: 'var(--text-xs)' }}><span>name</span><span>--tone</span><span>--tone-wash</span><span>--tone-fill</span><span>--tone-line</span></div>
      {theme.tinted.map(n => <Tint key={n} name={n} />)}
      <div style={{ display: 'flex', gap: 24, paddingTop: 8 }}>{Object.keys(theme.soft).map(n => <span key={n}><span style={{ color: `var(--${n}-soft)`, fontWeight: 600 }}>Softer text</span> <span class="mono sub" style={{ fontSize: 'var(--text-xs)' }}>--{n}-soft</span></span>)}</div>
    </div>) },
  palette: { title: 'Palette', from: 'theme/verdigris.json · palette', use: 'The raw colors the roles point at. Only the theme file, the code colors, the terminal and the faces in Automations read these names. A screen uses a role.', body: () => <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '14px 28px' }}>{Object.entries(palette).map(([n, hex]) => <Swatch key={n} v={`--${n}`} code={hex} use={Object.keys(roles).filter(r => roles[r] === n).map(r => `--${kebab(r)}`).join(', ') || PALETTE_USE[n]} />)}</div> },
  states: { title: 'States', from: 'states.ts STATE', use: 'Each state has one glyph, one tone and one name, everywhere. The glyph is always there, so a state never depends on color alone.', cells: Object.entries(STATE).map(([k, s]) => cell(s.name, `STATE.${k}`, <><GlyphBox look={s} /><span style={{ color: s.color, fontWeight: 600 }}>{s.glyph} {s.name}</span><Pill tone={s.tone === Tone.Quiet ? undefined : s.tone}>3</Pill></>)) },
  type: { title: 'Type', from: 'theme/verdigris.json · text, fonts', use: 'Six sizes. One family for the interface, and one for code, refs, paths and counts. The interface stack starts with Inter and falls back to Noto Sans. The app ships neither, so it uses what the computer has.', cells: [
    ...Object.entries(theme.text).reverse().map(([k, px]) => cell(`${px.replace('px', '')} pixels`, `--text-${k}`, <span style={{ fontSize: `var(--text-${k})`, lineHeight: 1.4, fontWeight: ['2xl', 'xl', 'lg'].includes(k) ? 700 : 400 }}>{TYPE_USE[k][0]}</span>, TYPE_USE[k][1])),
    cell('Label', 'lbl', <span class="lbl">Runs in</span>, 'Before a field in a form.'),
    cell('Second line', 'sub, said', <><span class="sub">The page the desktop app opens on</span><span class="said">read 2m ago</span></>, 'said is the smaller one.'),
    cell('Group heading', 'side-label', <span class="side-label">Needs you</span>, 'The only capitals in the app.'),
    cell('Section heading', 'sect', <span class="sect">Commits</span>),
    cell('Age', 'age', <span class="age">52m</span>, 'How long ago, with the time in its tooltip.'),
    cell('Code, refs and commands', 'mono', <><span class="mono" style={{ fontSize: 'var(--text-sm)' }}>npm test -- checkout</span><span class="mono" style={{ fontSize: 'var(--text-xs)', fontWeight: 600 }}>#231  ENG-412  7/12</span></>),
    cell('Terminal', '12.5 mono, line height 1.2', <span class="mono" style={{ fontSize: 12.5, lineHeight: 1.2 }}>● Read(src/parse/tokenizer.ts)</span>, 'The one size of its own: it has to fit the grid.'),
  ] },
  shape: { title: 'Corners, space and shadow', from: 'theme/verdigris.json · radius, shadow, layer', use: 'Pick from these. A check in the repo stops a new corner, shadow or text size typed by hand.', cells: [
    cell('Corners', '--radius-…', Object.entries(theme.radius).map(([k, r]) => <div key={k} style={{ textAlign: 'center', width: 130 }}><div style={{ height: 44, borderRadius: `var(--radius-${k})`, background: 'var(--raised)', border: '1px solid var(--border)' }} /><div class="mono" style={{ fontSize: 'var(--text-xs)', marginTop: 6 }}>{k} · {r}</div><div class="sub" style={{ fontSize: 'var(--text-xs)', lineHeight: '14px' }}>{RADIUS_USE[k]}</div></div>), '', true),
    cell('Space', 'gap and padding', ['2', '4', '6', '8', '10', '12', '14', '18', '22'].map(g => <div key={g} style={{ textAlign: 'center' }}><div style={{ width: Number(g) * 2, height: 28, margin: '0 auto', background: 'var(--accent)', borderRadius: 'var(--radius-xs)' }} /><div class="mono" style={{ fontSize: 'var(--text-xs)', marginTop: 6, width: 44 }}>{g}</div></div>), '8 between things in a row, 14 between blocks, 18 and 22 around a page. Drawn at twice the size.', true),
    ...Object.keys(theme.shadow).map(k => cell(`${k[0].toUpperCase()}${k.slice(1)} shadow`, `--shadow-${k}`, <div style={{ width: 200, height: 54, borderRadius: 'var(--radius-lg)', background: 'var(--panel)', border: '1px solid var(--border)', boxShadow: `var(--shadow-${k})` }} />, SHADOW_USE[k])),
    cell('Layers', '--layer-…', Object.entries(theme.layer).map(([k, n]) => <span key={k} class="mono sub" style={{ fontSize: 'var(--text-xs)' }}>{k} {n}</span>), 'What sits over what, from a sticky header up to a toast.'),
    cell('Focus', ':focus-visible', <span class="b b-line" style={{ outline: '2px solid var(--accent)', outlineOffset: -2 }}>Focused</span>, 'Two pixels of the accent, inside the edge.'),
  ] },
  icons: { title: 'Icons', from: 'ui.tsx ICON', use: 'Line icons on a 24 grid with round ends, drawn in the color of the text around them. 14 pixels and 2 wide in a normal button, 12 and 2.2 in a small one. Look here before drawing a new one.', body: () => <div style={{ display: 'grid', gridTemplateColumns: 'repeat(9, minmax(0, 1fr))', gap: 10 }}>{Object.entries(ICON).map(([k, d]) => tile(d, k))}</div> },
  marks: { title: 'Logo and small marks', from: 'gear.ts, screens/automation-art.tsx', use: 'The gear is the app’s only logo. The small marks stand for an automation’s answer, and the field icons sit beside its settings.', cells: [
    cell('Gear', 'artPath(GEAR)', [40, 28, 16].map(n => <svg key={n} width={n} height={n} viewBox="-2 -2 28 28" aria-hidden="true" style={{ fill: 'var(--accent)' }}><path d={artPath(GEAR)} /></svg>), 'Sidebar, tray and app icon.'),
    ...(['off', 'ask', 'agent', 'auto', 'on'] as const).map(a => cell({ off: 'Off', ask: 'Ask me', agent: 'Agent decides', auto: 'Automatic', on: 'On' }[a], `<Mark answer="${a}" />`, <span class="auto-answer" data-answer={a} style={{ width: 'auto' }}><Mark answer={a} />{{ off: 'Off', ask: 'Ask me', agent: 'Agent decides', auto: 'Automatic', on: 'On' }[a]}</span>)),
    cell('Field icons', '<FieldIcon id="…" />', ['age', 'how', 'may', 'env'].map(i => <span key={i} class="sub" style={{ display: 'inline-flex', gap: 7, alignItems: 'center' }}><FieldIcon id={i} /><span class="mono" style={{ fontSize: 'var(--text-xs)' }}>{i}</span></span>)),
  ] },
  codeThemes: { title: 'Code colors', from: 'app.css [data-code], codethemes.ts, highlight.js', use: 'The eleven themes of Settings, General, Code colors. Dominus is the default and lives in app.css. The others come from highlight.js without their backgrounds, so added and removed lines keep their color.', width: 1120, body: () => <CodeThemes /> },
}

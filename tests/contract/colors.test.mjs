import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

import { CONF, GHOSTTY, REPO } from '../harness.mjs'

const theme = JSON.parse(readFileSync(join(REPO, 'theme', 'app.json'), 'utf8'))
const P = theme.palette
const ROLE = Object.fromEntries(Object.entries(theme.roles).map(([role, name]) => [role, P[name]]))
const state = name => ({ glyph: theme.workspaceStates[name].glyph, color: ROLE[theme.workspaceStates[name].color] })

const rgb = color => [1, 3, 5].map(i => Number.parseInt(color.slice(i, i + 2), 16) / 255)
const light = color => {
  const [r, g, b] = color.map(v => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const contrast = (a, b) => {
  const [dark, bright] = [light(a), light(b)].sort((x, y) => x - y)
  return (bright + 0.05) / (dark + 0.05)
}

test('a Claude tab’s glyph and color are the theme’s state', async () => {
  const { STATE, WATCHING } = await import(join(CONF, 'core/palette.ts'))
  for (const s of ['needs', 'working', 'done', 'idle']) assert.deepEqual(STATE[s], state(s), s)
  assert.deepEqual(WATCHING, state('watching'))
  assert.deepEqual([STATE.needs, STATE.working, STATE.done, STATE.idle, WATCHING].map(s => s.color), [P.orange, P.blue, P.green, P.gray7, P.violet])
})

function hexes() {
  const files = ['layout.conf', 'tmux.conf', 'theme.conf'].map(f => join(GHOSTTY, f))
  for (const dir of [join(GHOSTTY, 'bin'), join(GHOSTTY, 'bin', 'lib')]) for (const d of readdirSync(dir)) if (statSync(join(dir, d)).isFile()) files.push(join(dir, d))
  const out = {}
  for (const f of files)
    for (const m of readFileSync(f, 'utf8').matchAll(/#[0-9a-fA-F]{6}\b/g)) (out[m[0].toLowerCase()] ??= new Set()).add(f.slice(GHOSTTY.length + 1))
  return out
}

test('every hex the workspace’s tmux configs use is a theme color', () => {
  const name = Object.fromEntries(Object.entries(P).map(([k, v]) => [v, k]))
  assert.deepEqual(
    Object.fromEntries(Object.keys(hexes()).sort().map(h => [h, name[h] ?? null])),
    {
      '#151517': 'well',
      '#2b2b2f': 'gray1',
      '#38383d': 'gray2',
      '#8d8d96': 'gray5',
      '#a6a6af': 'gray7',
      '#dcc274': 'yellow',
      '#f0757f': 'red',
      '#f0f0f2': 'chalk',
      '#f3f3f5': 'text',
    },
  )
  for (const conf of ['layout.conf', 'tmux.conf']) {
    const text = readFileSync(join(GHOSTTY, conf), 'utf8')
    assert.match(text, /^set -g pane-border-style "fg=#38383d"$/m, conf)
    assert.match(text, /^set -g pane-active-border-style "fg=#\{@accent\}"$/m, conf)
    assert.match(text, /^set -g mode-style "bg=#38383d,fg=#f3f3f5"$/m, conf)
    assert.match(text, /^source-file -F "#\{d:current_file\}\/theme\.conf"$/m, conf)
  }
  const tabs = readFileSync(join(GHOSTTY, 'tmux.conf'), 'utf8')
  assert.match(tabs, /^set -g @claude_pane ".*#\{==:#\{pane_current_command\},claude\}/m)
  for (const key of ['MouseDrag1Pane', 'DoubleClick1Pane', 'TripleClick1Pane']) {
    assert.match(tabs, new RegExp(`^bind -n ${key} .*#\\{E:@tmux_selects\\}" \\{ copy-mode -[MH]\\b`, 'm'), key)
  }
  assert.match(tabs, /window-status-bell-style "bg=#f0757f,/)
})

test('theme.conf’s accent is the theme’s, for both tmux servers', () => {
  const conf = readFileSync(join(GHOSTTY, 'theme.conf'), 'utf8')
  assert.match(conf, new RegExp(`^set -g @accent "${ROLE.accent}"$`, 'm'))
  assert.match(conf, new RegExp(`^set -g @accent_ink "${ROLE.accentInk}"$`, 'm'))
})

test('config.ghostty draws the terminal in the theme’s palette', () => {
  const conf = readFileSync(join(GHOSTTY, 'config.ghostty'), 'utf8')
  const get = key => conf.match(new RegExp(`^${key} = (#[0-9a-f]{6})$`, 'm'))?.[1]
  assert.doesNotMatch(conf, /^theme = /m)
  assert.equal(get('background'), ROLE.window)
  assert.equal(get('foreground'), ROLE.fg)
  assert.equal(get('cursor-color'), ROLE.accent)
  assert.equal(get('cursor-text'), ROLE.accentInk)
  assert.equal(get('selection-background'), P.gray2)
  assert.equal(get('selection-foreground'), P.text)
  const ansi = Object.fromEntries([...conf.matchAll(/^palette = (\d+)=(#[0-9a-f]{6})$/gm)].map(m => [Number(m[1]), m[2]]))
  assert.equal(Object.keys(ansi).length, 16)
  const hues = [P.red, P.green, P.yellow, P.blue, P.violet, P.sky]
  hues.forEach((hex, i) => {
    assert.equal(ansi[i + 1], hex, `ANSI ${i + 1}`)
    assert.equal(ansi[i + 9], hex, `ANSI ${i + 9}`)
  })
  assert.deepEqual([ansi[0], ansi[7], ansi[8], ansi[15]], [P.gray2, P.gray8, P.gray4, P.gray7])
})

test('the desktop CSS and the app icon are current with the theme', async () => {
  const { css, CSS_FILE, icon, ICON_FILE } = await import(join(REPO, 'theme', 'build.mjs'))
  assert.equal(readFileSync(CSS_FILE, 'utf8'), css(theme), 'run node theme/build.mjs')
  assert.equal(readFileSync(ICON_FILE, 'utf8'), icon(theme), 'run node theme/build.mjs')
})

test('text and state colors are readable on every surface of the desktop app', () => {
  const at = name => rgb(theme.shades[name] ?? ROLE[name])
  const mix = (color, percent, under) => color.map((v, i) => v * (Number.parseFloat(percent) / 100) + under[i] * (1 - Number.parseFloat(percent) / 100))
  const weak = []
  const check = (what, text, surface) => contrast(text, surface) < 4.5 && weak.push(`${what}: ${contrast(text, surface).toFixed(2)}`)
  const tones = theme.tinted.filter(t => t !== 'accent')
  for (const surface of ['window', 'bg', 'float', 'card', 'raised']) {
    for (const text of ['fg', 'soft', 'sub', 'link', ...tones]) check(`${text} on ${surface}`, at(text), at(surface))
    if (surface === 'raised') continue
    for (const tone of tones) {
      const text = tone === 'danger' ? mix(at(tone), theme.soft.danger, [1, 1, 1]) : at(tone)
      check(`a ${tone} badge on ${surface}`, text, mix(at(tone), theme.tints.fill, at(surface)))
    }
  }
  for (const surface of ['lifted', 'aside']) for (const text of ['fg', 'soft', 'sub', 'link', 'warn', 'info', 'watch', 'ok']) check(`${text} on ${surface}`, at(text), at(surface))
  for (const surface of ['lifted', 'aside']) for (const epic of theme.epics) check(`epic ${epic} on ${surface}`, mix(rgb(epic), '82%', [1, 1, 1]), mix(rgb(epic), '15%', at(surface)))
  const pairs = [['fg', 'border'], ['soft', 'border'], ['sub', 'border'], ['fg', 'borderStrong'], ['sub', 'hover'], ['sub', 'selected'], ['dim', 'selected'], ['dim', 'hover'], ['muted', 'sunken'], ['muted', 'card'], ['accentInk', 'accent'], ['dangerInk', 'danger'], ['window', 'warn']]
  for (const [text, surface] of pairs) check(`${text} on ${surface}`, at(text), at(surface))
  assert.deepEqual(weak, [])
})

test('the tray icon is easy to see on a dark and a light panel', () => {
  const { gear, tile } = theme.icon
  assert.ok(contrast(rgb(gear), rgb(tile)) >= 7, 'the gear on its tile')
  for (const panel of ['#1b1e20', '#202326', '#eff0f1', '#ffffff']) {
    const seen = Math.max(contrast(rgb(gear), rgb(panel)), contrast(rgb(tile), rgb(panel)))
    assert.ok(seen >= 7, `on ${panel}: ${seen.toFixed(2)}`)
  }
})

test('the diagram plugin draws in the desktop app’s colors', async () => {
  const mod = 'plugins/diagram-pane/hooks/theme.ts'
  const kit = 'plugins/diagram-pane/skills/make-diagram/svg-kit.md'
  const { COLORS, MERMAID_CONFIG } = await import(join(REPO, mod))
  const wrong = []
  for (const [name, hex] of Object.entries(COLORS)) if (hex !== P[name]) wrong.push(`${mod}: ${name} is ${hex}, theme/app.json has ${P[name]}`)
  const kitColors = {
    '#151517': 'well',
    '#1e1e21': 'sheet',
    '#27272b': 'card',
    '#2b2b2f': 'gray1',
    '#38383d': 'gray2',
    '#4b4b52': 'gray3',
    '#8d8d96': 'gray5',
    '#a6a6af': 'gray7',
    '#f3f3f5': 'text',
    '#7fb0f5': 'blue',
  }
  const used = new Set([...readFileSync(join(REPO, kit), 'utf8').matchAll(/#[0-9a-fA-F]{6}\b/g)].map(m => m[0].toLowerCase()))
  for (const hex of used) {
    const name = kitColors[hex]
    if (!name) wrong.push(`${kit}: ${hex} isn’t in this test’s list of theme colors`)
    else if (hex !== P[name]) wrong.push(`${kit}: ${name} is ${hex}, theme/app.json has ${P[name]}`)
  }
  assert.deepEqual(wrong, [])
  const app = await import(join(REPO, 'desktop/src/renderer/drawing.ts'))
  assert.deepEqual(MERMAID_CONFIG.themeVariables, app.MERMAID_CONFIG.themeVariables, `${mod} and the app’s drawing.ts draw Mermaid differently`)
})

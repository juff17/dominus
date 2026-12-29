import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

import { CONF, GHOSTTY, REPO } from '../harness.mjs'

const read = name => JSON.parse(readFileSync(join(REPO, 'theme', name), 'utf8'))
const theme = read('workspace.json')
const P = theme.palette
const ACCENT = P[theme.roles.accent]
const ACCENT_INK = P[theme.roles.accentInk]
const state = name => ({ glyph: theme.states[name].glyph, color: P[theme.states[name].color] })

test('a Claude tab’s glyph and color are the theme’s state', async () => {
  const { STATE, WATCHING } = await import(join(CONF, 'core/palette.ts'))
  for (const s of ['needs', 'working', 'done', 'idle']) assert.deepEqual(STATE[s], state(s), s)
  assert.deepEqual(WATCHING, state('watching'))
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
      '#0a0b0b': 'crust',
      '#262b2a': 'surface0',
      '#373d3c': 'surface1',
      '#5fcca9': 'patina',
      '#738f87': 'overlay1',
      '#a2bdb5': 'subtext0',
      '#d9e9e3': 'text',
      '#e6d27c': 'yellow',
      '#f2647e': 'red',
    },
  )
  for (const conf of ['layout.conf', 'tmux.conf']) {
    const text = readFileSync(join(GHOSTTY, conf), 'utf8')
    assert.match(text, /^set -g pane-border-style "fg=#373d3c"$/m, conf)
    assert.match(text, /^set -g pane-active-border-style "fg=#\{@accent\}"$/m, conf)
    assert.match(text, /^set -g mode-style "bg=#373d3c,fg=#d9e9e3"$/m, conf)
    assert.match(text, /^source-file -F "#\{d:current_file\}\/theme\.conf"$/m, conf)
  }
  const tabs = readFileSync(join(GHOSTTY, 'tmux.conf'), 'utf8')
  assert.match(tabs, /^set -g @claude_pane ".*#\{==:#\{pane_current_command\},claude\}/m)
  for (const key of ['MouseDrag1Pane', 'DoubleClick1Pane', 'TripleClick1Pane']) {
    assert.match(tabs, new RegExp(`^bind -n ${key} .*#\\{E:@tmux_selects\\}" \\{ copy-mode -[MH]\\b`, 'm'), key)
  }
  assert.match(tabs, /window-status-bell-style "bg=#f2647e,/)
})

test('theme.conf’s accent is the theme’s, for both tmux servers', () => {
  const conf = readFileSync(join(GHOSTTY, 'theme.conf'), 'utf8')
  assert.match(conf, new RegExp(`^set -g @accent "${ACCENT}"$`, 'm'))
  assert.match(conf, new RegExp(`^set -g @accent_ink "${ACCENT_INK}"$`, 'm'))
})

test('config.ghostty draws the terminal in the theme’s palette', () => {
  const conf = readFileSync(join(GHOSTTY, 'config.ghostty'), 'utf8')
  const get = key => conf.match(new RegExp(`^${key} = (#[0-9a-f]{6})$`, 'm'))?.[1]
  assert.doesNotMatch(conf, /^theme = /m)
  assert.equal(get('background'), P.base)
  assert.equal(get('foreground'), P.text)
  assert.equal(get('cursor-color'), ACCENT)
  assert.equal(get('cursor-text'), ACCENT_INK)
  const ansi = Object.fromEntries([...conf.matchAll(/^palette = (\d+)=(#[0-9a-f]{6})$/gm)].map(m => [Number(m[1]), m[2]]))
  assert.equal(Object.keys(ansi).length, 16)
  const hues = [P.red, P.green, P.yellow, P.blue, P.rose, P.patina]
  hues.forEach((hex, i) => {
    assert.equal(ansi[i + 1], hex, `ANSI ${i + 1}`)
    assert.equal(ansi[i + 9], hex, `ANSI ${i + 9}`)
  })
  assert.deepEqual([ansi[0], ansi[7], ansi[8], ansi[15]], [P.surface1, P.subtext1, P.overlay0, P.subtext0])
})

test('the desktop CSS and the app icon are current with the theme', async () => {
  const { css, CSS_FILE, icon, ICON_FILE } = await import(join(REPO, 'theme', 'build.mjs'))
  const app = read('app.json')
  assert.equal(readFileSync(CSS_FILE, 'utf8'), css(app), 'run node theme/build.mjs')
  assert.equal(readFileSync(ICON_FILE, 'utf8'), icon(app), 'run node theme/build.mjs')
})

test('text and state colors are readable on every surface of the desktop app', () => {
  const app = read('app.json')
  const rgb = color => [1, 3, 5].map(i => Number.parseInt(color.slice(i, i + 2), 16) / 255)
  const at = name => rgb(app.shades[name] ?? app.palette[app.roles[name]])
  const mix = (color, percent, under) => color.map((v, i) => v * (Number.parseFloat(percent) / 100) + under[i] * (1 - Number.parseFloat(percent) / 100))
  const light = color => {
    const [r, g, b] = color.map(v => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
  }
  const contrast = (a, b) => {
    const [dark, bright] = [light(a), light(b)].sort((x, y) => x - y)
    return (bright + 0.05) / (dark + 0.05)
  }
  const weak = []
  const check = (what, text, surface) => contrast(text, surface) < 4.5 && weak.push(`${what}: ${contrast(text, surface).toFixed(2)}`)
  const tones = app.tinted.filter(t => t !== 'accent')
  for (const surface of ['window', 'bg', 'float', 'card', 'raised']) {
    for (const text of ['fg', 'soft', 'sub', ...tones]) check(`${text} on ${surface}`, at(text), at(surface))
    if (surface === 'raised') continue
    for (const tone of tones) {
      const text = tone === 'danger' ? mix(at(tone), app.soft.danger, [1, 1, 1]) : at(tone)
      check(`a ${tone} badge on ${surface}`, text, mix(at(tone), app.tints.fill, at(surface)))
    }
  }
  const pairs = [['fg', 'border'], ['soft', 'border'], ['sub', 'border'], ['fg', 'borderStrong'], ['sub', 'hover'], ['sub', 'selected'], ['dim', 'selected'], ['dim', 'hover'], ['muted', 'sunken'], ['muted', 'card'], ['accentInk', 'accent'], ['dangerInk', 'danger'], ['window', 'warn']]
  for (const [text, surface] of pairs) check(`${text} on ${surface}`, at(text), at(surface))
  assert.deepEqual(weak, [])
})

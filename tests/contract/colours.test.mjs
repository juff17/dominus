import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import vm from 'node:vm'

import { CONF, GHOSTTY, REPO } from '../harness.mjs'

const theme = JSON.parse(readFileSync(join(REPO, 'theme', 'verdigris.json'), 'utf8'))
const P = theme.palette
const ACCENT = P[theme.roles.accent]
const ACCENT_INK = P[theme.roles.accentInk]
const state = name => ({ glyph: theme.states[name].glyph, color: P[theme.states[name].color] })
const TRAY_FILE = join(REPO, 'plasmoid', 'dev.dotfiles.agents', 'contents', 'ui', 'palette.js')

function loadTray() {
  const ctx = {}
  vm.runInNewContext(readFileSync(TRAY_FILE, 'utf8').replace(/^\.pragma library$/m, ''), ctx)
  return ctx
}
const M = loadTray()

test('palette.js gives each of its colours the theme’s hex', () => {
  for (const name of ['crust', 'mantle', 'base', 'surface0', 'surface1', 'overlay0', 'overlay1', 'subtext0', 'subtext1', 'text', 'blue', 'peach', 'red', 'green', 'mauve', 'rose', 'patina'])
    assert.equal(M[name].toLowerCase(), P[name], name)
  assert.equal(M.accent, ACCENT)
})

test('the tray’s section colours and glyphs are the theme’s states', () => {
  assert.equal(M.section.you, state('needs').color)
  assert.equal(M.section.broke, state('broke').color)
  assert.equal(M.section.work, state('working').color)
  assert.equal(M.section.done, state('done').color)
  assert.equal(M.section.watch, state('watching').color)
  assert.equal(M.tint.you, `#14${M.section.you.slice(1)}`)
  assert.equal(M.tint.broke, `#14${M.section.broke.slice(1)}`)
  const chip = readFileSync(join(TRAY_FILE, '..', 'Chip.qml'), 'utf8')
  assert.match(chip, new RegExp(`border\\.color: "#38${M.section.you.slice(1)}"`))
  const kinds = Object.fromEntries([...chip.matchAll(/\["(\w+)", "(.)", (?:true|false)\]/g)].map(m => [m[1], m[2]]))
  assert.deepEqual(kinds, { you: state('needs').glyph, broke: state('broke').glyph, work: state('working').glyph, watch: state('watching').glyph, done: state('done').glyph })
})

test('a Claude tab’s glyph and colour are the theme’s state', async () => {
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

test('every hex the workspace’s tmux configs use is a theme colour', () => {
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
  assert.equal(readFileSync(CSS_FILE, 'utf8'), css(theme), 'run node theme/build.mjs')
  assert.equal(readFileSync(ICON_FILE, 'utf8'), icon(theme), 'run node theme/build.mjs')
})

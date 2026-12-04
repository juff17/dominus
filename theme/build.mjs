#!/usr/bin/env node
// Makes the desktop's CSS variables and the Dominus icon (the TUI rail's
// gear on a tile) from theme/verdigris.json:
//   node theme/build.mjs           writes desktop/src/renderer/theme.css and
//                                  theme/dominus.svg
//   node theme/build.mjs --check   fails when either is out of date
// tests/contract/colours.test.mjs runs the check. install.sh puts the icon in
// the icon theme for the app's launcher and window and the Agents widget.

import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { iconSvg } from '../desktop/src/gear.ts'

const HERE = import.meta.dirname
export const THEME_FILE = join(HERE, 'verdigris.json')
export const CSS_FILE = join(HERE, '..', 'desktop', 'src', 'renderer', 'theme.css')
export const ICON_FILE = join(HERE, 'dominus.svg')

const readTheme = () => JSON.parse(readFileSync(THEME_FILE, 'utf8'))

const kebab = s => s.replace(/[A-Z]/g, c => `-${c.toLowerCase()}`)

export function css(theme = readTheme()) {
  const p = theme.palette
  const lines = ['/* Made from theme/verdigris.json by theme/build.mjs; edit that, not this. */', ':root {']
  for (const [k, v] of Object.entries(p)) lines.push(`  --${kebab(k)}: ${v};`)
  for (const [k, v] of Object.entries(theme.roles)) lines.push(`  --${kebab(k)}: var(--${kebab(v)});`)
  for (const [k, v] of Object.entries(theme.states)) lines.push(`  --state-${k}: var(--${kebab(v.color)});`)
  for (const [k, v] of Object.entries(theme.fonts)) lines.push(`  --font-${k}: ${v};`)
  for (const [k, v] of Object.entries(theme.radius)) lines.push(`  --radius-${k}: ${v};`)
  lines.push('}', '')
  return lines.join('\n')
}

export function icon(theme = readTheme()) {
  const p = theme.palette
  return iconSvg({ gear: p.patina, tile: p.mantle, edge: p.surface0 })
}

if (import.meta.main) {
  for (const [file, want] of [
    [CSS_FILE, css()],
    [ICON_FILE, icon()],
  ]) {
    if (process.argv.includes('--check')) {
      let have = ''
      try {
        have = readFileSync(file, 'utf8')
      } catch {}
      if (have !== want) {
        process.stderr.write(`${file} is out of date: run node theme/build.mjs\n`)
        process.exitCode = 1
      }
    } else writeFileSync(file, want)
  }
}

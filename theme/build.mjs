#!/usr/bin/env node
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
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
  const lines = [':root {']
  for (const [k, v] of Object.entries(p)) lines.push(`  --${kebab(k)}: ${v};`)
  for (const [k, v] of Object.entries(theme.roles)) lines.push(`  --${kebab(k)}: var(--${kebab(v)});`)
  for (const [k, v] of Object.entries(theme.shades)) lines.push(`  --${k}: ${v};`)
  for (const role of theme.tinted) for (const [k, v] of Object.entries(theme.tints)) lines.push(`  --${role}-${k}: color-mix(in srgb, var(--${role}) ${v}, transparent);`)
  for (const [k, v] of Object.entries(theme.soft)) lines.push(`  --${k}-soft: color-mix(in srgb, var(--${k}) ${v}, white);`)
  for (const [k, v] of Object.entries(theme.fonts)) lines.push(`  --font-${k}: ${v};`)
  for (const group of ['radius', 'text', 'shadow', 'layer']) for (const [k, v] of Object.entries(theme[group])) lines.push(`  --${group}-${k}: ${v};`)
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
      } catch (err) {
        if (err.code !== 'ENOENT') throw err
      }
      if (have !== want) {
        process.stderr.write(`${file} is out of date: run node theme/build.mjs\n`)
        process.exitCode = 1
      }
    } else writeFileSync(file, want)
  }
}

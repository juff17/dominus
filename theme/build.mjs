#!/usr/bin/env node
// Makes the desktop's CSS variables from theme/verdigris.json:
//   node theme/build.mjs           writes desktop/src/renderer/theme.css
//   node theme/build.mjs --check   fails when that file is out of date
// tests/contract/colours.test.mjs runs the check.

import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const HERE = import.meta.dirname
export const THEME_FILE = join(HERE, 'verdigris.json')
export const CSS_FILE = join(HERE, '..', 'desktop', 'src', 'renderer', 'theme.css')

const kebab = s => s.replace(/[A-Z]/g, c => `-${c.toLowerCase()}`)

export function css(theme = JSON.parse(readFileSync(THEME_FILE, 'utf8'))) {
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

if (import.meta.main) {
  const want = css()
  if (process.argv.includes('--check')) {
    let have = ''
    try {
      have = readFileSync(CSS_FILE, 'utf8')
    } catch {}
    if (have !== want) {
      process.stderr.write(`${CSS_FILE} is out of date: run node theme/build.mjs\n`)
      process.exit(1)
    }
  } else writeFileSync(CSS_FILE, want)
}

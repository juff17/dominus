import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DIST } from './paths.mjs'

const PSEUDO = ['focus-visible', 'focus-within', 'focus', 'hover', 'active', 'open']
const WINDOW = { '@media (min-height: 700px) {': 'is-tall', '@media (max-width: 1180px) {': 'is-slim' }

export const units = css => css.replace(/(?<![\w#.-])(-?\d*\.?\d+)v([hw])\b/g, (_, n, axis) => `calc(${n} * var(--ds-v${axis}))`)

export const held = css => PSEUDO.reduce((text, name) => text.replace(new RegExp(`:${name}(?![-\\w])`, 'g'), `:is(:${name}, .is-${name})`), css)

export const windowRules = css => {
  const out = Object.entries(WINDOW).reduce((text, [rule, flag]) => text.replaceAll(rule, `:where(.ds-root.${flag}) {`), css)
  const left = [...out.matchAll(/@media \([^)]*\)/g)].map(m => m[0]).filter(m => !m.includes('reduced-motion'))
  if (left.length) throw new Error(`css.mjs doesn't know ${left.join(', ')}: add it to WINDOW`)
  return out
}

export const flagsOf = (width, height) => `${height >= 700 ? ' is-tall' : ''}${width <= 1180 ? ' is-slim' : ''}`

function swap(text, from, to) {
  if (!text.includes(from)) throw new Error(`app.css no longer has ${JSON.stringify(from)}`)
  return text.replace(from, to)
}

const OWN = `.ds-root { --ds-vw: 14.4px; --ds-vh: 9px; position: relative; overflow: hidden; contain: layout; color-scheme: dark; }
input.is-mixed { appearance: none; width: 13px; height: 13px; border-radius: 2px; background: linear-gradient(var(--crust), var(--crust)) center / 7px 2px no-repeat, var(--patina); }
`

export function boardCss() {
  const read = file => readFileSync(join(DIST, file), 'utf8')
  let app = swap(read('app.css'), '\nbody {', '\n.ds-root {')
  app = swap(app, 'html, body, #app { margin: 0; height: 100%; }', 'body { margin: 0; }\n#app { margin: 0; height: 100%; }')
  app = swap(app, ':root:has(', '.ds-root:has(')
  const all = [read('theme.css'), read('xterm.css'), app, read('logs.css'), read('hub.css')].join('\n')
  return windowRules(held(units(all)).replace(/\/\*[\s\S]*?\*\//g, '')) + OWN
}

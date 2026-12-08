import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { SCHEMES, schemeOf, scoped } from './codecolours.ts'

const STYLES = join(import.meta.dirname, '../../node_modules/highlight.js/styles')

test("a scheme's rules colour the diff's text alone, under its own name, and never its backgrounds", () => {
  const css = `pre code.hljs { display: block; padding: 1em }
code.hljs { padding: 3px 5px }
/* Theme: X */
.hljs { color: #c9d1d9; background: #0d1117 }
.hljs-keyword,
.hljs-meta .hljs-keyword { color: #ff7b72 }
.hljs-addition { color: #aff5b4; background-color: #033a16 }
.hljs ::selection { background: #333 }`
  assert.equal(
    scoped(css, 'github-dark'),
    [
      '[data-code="github-dark"] .cd-t { color: #c9d1d9 }',
      '[data-code="github-dark"] .cd-t .hljs-keyword, [data-code="github-dark"] .cd-t .hljs-meta .hljs-keyword { color: #ff7b72 }',
      '[data-code="github-dark"] .cd-t .hljs-addition { color: #aff5b4 }',
    ].join('\n'),
  )
})

test('every scheme the setting offers is a highlight.js file that gives rules', () => {
  for (const [name, file] of Object.entries(SCHEMES)) {
    const rules = scoped(readFileSync(join(STYLES, `${file}.css`), 'utf8'), name)
    assert.match(rules, /(^|, )\[data-code="[^"]+"\] \.cd-t(, | \{ )[^}]*color: /m, `${file} has no colour for the text`)
    assert.match(rules, /\.hljs-keyword/, `${file} has no keyword colour`)
    assert.doesNotMatch(rules, /background/, file)
  }
})

test('the setting offers the app’s own colours and every scheme here, no more', () => {
  const catalog = readFileSync(join(import.meta.dirname, '../../../backend/settings/catalog.ts'), 'utf8')
  const list = /export const CODE_COLOURS = \[([^\]]*)\]/.exec(catalog)?.[1] ?? ''
  assert.deepEqual([...list.matchAll(/'([^']+)'/g)].map(m => m[1]), ['dominus', ...Object.keys(SCHEMES)])
})

test('a scheme the setting no longer offers is the app’s own colours', () => {
  assert.equal(schemeOf('nord'), 'nord')
  assert.equal(schemeOf('solarized-light'), 'dominus')
  assert.equal(schemeOf(undefined), 'dominus')
  assert.equal(schemeOf('toString'), 'dominus')
})

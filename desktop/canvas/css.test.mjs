import assert from 'node:assert/strict'
import { test } from 'node:test'

import { flagsOf, held, units, windowRules } from './css.mjs'

test('window units follow the board, not the canvas', () => {
  assert.equal(units('width: min(460px, 92vw); top: -10vh'), 'width: min(460px, calc(92 * var(--ds-vw))); top: calc(-10 * var(--ds-vh))')
  assert.equal(units('color: #12vh; .x2vw { gap: 4px }'), 'color: #12vh; .x2vw { gap: 4px }')
})

test('hover, focus and open get a class that holds the look', () => {
  assert.equal(held('.b:hover { }'), '.b:is(:hover, .is-hover) { }')
  assert.equal(held('a:focus-visible, a:focus-within, a:focus { }'), 'a:is(:focus-visible, .is-focus-visible), a:is(:focus-within, .is-focus-within), a:is(:focus, .is-focus) { }')
  assert.equal(held('select:open::picker(select) { }'), 'select:is(:open, .is-open)::picker(select) { }')
})

test('rules about the window size become classes on the board', () => {
  assert.equal(windowRules('@media (min-height: 700px) { .a { } }'), ':where(.ds-root.is-tall) { .a { } }')
  assert.throws(() => windowRules('@media (max-width: 900px) { .a { } }'), /doesn't know @media \(max-width: 900px\)/)
  assert.equal(windowRules('@media (prefers-reduced-motion: no-preference) { }'), '@media (prefers-reduced-motion: no-preference) { }')
  assert.equal(flagsOf(1440, 900), ' is-tall')
  assert.equal(flagsOf(960, 600), ' is-slim')
})

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import theme from '../../theme/verdigris.json' with { type: 'json' }

const read = (...path) => readFileSync(join(import.meta.dirname, ...path), 'utf8')
const gallery = ['foundations', 'controls', 'labels', 'rows', 'overlays'].map(name => read('gallery', `${name}.tsx`)).join('\n')
const componentsIn = file => [...read('..', 'src', 'renderer', file).matchAll(/^export (?:const|function) ([A-Z][a-z]\w*)\b(?=[<(]| = \()/gm)].map(m => m[1])
const keysOf = name => [...gallery.split(`const ${name}`)[1].split('\n}')[0].matchAll(/^ {2}'?(\w+)'?:/gm)].map(m => m[1])

test('the Foundations page says what every color, size, corner and shadow of the theme is for', () => {
  assert.deepEqual(keysOf('ROLE_USE').sort(), [...Object.keys(theme.roles), ...Object.keys(theme.shades)].sort())
  assert.deepEqual(keysOf('TYPE_USE').sort(), Object.keys(theme.text).sort())
})

test('the Components page shows every shared part', () => {
  const parts = [...componentsIn('parts.tsx'), ...componentsIn('ui.tsx').filter(name => !['Chevron', 'Scrim'].includes(name))]
  assert.ok(parts.length > 15)
  assert.deepEqual(parts.filter(name => !gallery.includes(`<${name}`)), [])
})

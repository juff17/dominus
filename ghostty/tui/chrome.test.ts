// node --test ghostty/tui/chrome.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { keyHintsWidth, tabAt } from './chrome.ts'

test('hints and mode tabs are measured in cells, a wide character taking two', () => {
  assert.equal(keyHintsWidth([['q', 'quit']]), 6)
  assert.equal(keyHintsWidth([['q', '終了']]), 6)
  // 図表 is four cells: its tab runs from column 1 to 4, the next from 6.
  const modes = ['図表', 'diff']
  assert.equal(tabAt(modes, 4), 0)
  assert.equal(tabAt(modes, 5), -1)
  assert.equal(tabAt(modes, 6), 1)
})

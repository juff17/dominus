import assert from 'node:assert/strict'
import { test } from 'node:test'
import { clean } from './plain.ts'

test('clean strips C1 controls as well as C0 ones, because some terminals read U+009B as ESC [', () => {
  const why = 'clean must strip C1 controls (U+0080 to U+009F) too. Some terminals read U+009B as ESC [, so text left with it can still move the cursor or recolor the screen.'
  const c1 = Array.from({ length: 0x20 }, (_, i) => String.fromCharCode(0x80 + i)).join('')
  const out = clean(`red\u009b31mtext${c1}end\u001b[0m`)
  assert.doesNotMatch(out, /[\u0080-\u009f]/, why)
  assert.doesNotMatch(out, /[\u0000-\u001f\u007f]/, why)
  assert.equal(clean('café ünïcode'), 'café ünïcode', 'letters past U+009F stay')
})

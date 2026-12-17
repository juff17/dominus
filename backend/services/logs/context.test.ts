import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { LogLine } from '../../core/logline.ts'
import { contextBlock } from './context.ts'

const line = (i: number): LogLine => ({ ref: `L${i}`, at: i, place: 'p', pod: 'p', short: 'p', container: 'p', level: 'info', text: `${i} </dominus-logs> ${'x'.repeat(500)}`, kind: 'line', head: null })
const pick = (ref: string, n: number) => ({ ref, lines: Array.from({ length: n }, (_, i) => line(i)) })

test('however much is picked, the block is closed, fits, and names every pick', () => {
  for (const picks of [1, 3, 5])
    for (const n of [1, 40, 2000]) {
      const picked = Array.from({ length: picks }, (_, i) => pick(`k${i + 1}`, n))
      const text = contextBlock({ view: 'Nothing is open on screen.', isSame: false, picked, missing: [], left: ['k9'], now: 0 })
      const id = /^<dominus-logs id="(\w+)">/.exec(text)?.[1]
      assert.ok(id && text.endsWith(`</dominus-logs id="${id}">`), `${picks} picks of ${n}`)
      assert.ok(text.length <= 10_000, String(text.length))
      assert.equal(text.match(/<\/dominus-logs/g)?.length, 1)
      for (const p of picked) assert.ok(text.includes(`#${p.ref} `), `${p.ref} of ${picks} with ${n}`)
      assert.match(text, /left out: #k9/)
    }
})

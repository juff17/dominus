import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { MERMAID_CONFIG, sized } from './drawing.ts'

test('Mermaid draws in strict mode and the Diagrams screen never puts a drawing in the page as markup, because diagram source comes from agents', () => {
  const why = 'Mermaid must render with securityLevel \'strict\', and the SVG must show as an <img>, because diagram source comes from agents and nothing in it may run or load.'
  assert.equal(MERMAID_CONFIG.securityLevel, 'strict', why)
  assert.doesNotMatch(readFileSync(join(import.meta.dirname, 'screens', 'diagrams.tsx'), 'utf8'), /dangerouslySetInnerHTML|innerHTML/, why)
})

test('an SVG is sized from its viewBox, losing the width, height and style that would stretch it', () => {
  const out = sized('<svg id="d" width="100%" style="max-width: 320px;" viewBox="0 0 320 180"><rect/></svg>')
  assert.equal(out.width, 320)
  assert.equal(out.height, 180)
  assert.equal(out.svg, '<svg width="320" height="180" xmlns="http://www.w3.org/2000/svg" id="d" viewBox="0 0 320 180"><rect/></svg>')
})

test('an SVG with no viewBox takes its width and height, and keeps its own xmlns', () => {
  const out = sized(`<svg xmlns="http://www.w3.org/2000/svg" width='40px' height="30"><rect/></svg>`)
  assert.deepEqual([out.width, out.height], [40, 30])
  assert.match(out.svg, /^<svg width="40" height="30" xmlns="http:\/\/www.w3.org\/2000\/svg">/)
})

test('a source with no svg, or no size, is refused', () => {
  assert.throws(() => sized('flowchart TD'), /no <svg>/)
  assert.throws(() => sized('<svg><rect/></svg>'), /no size/)
})

import assert from 'node:assert/strict'

import { fc, holds } from '../../../tests/property.ts'
import { Breaks, Lines } from './lines.ts'

const text = fc.string({ unit: fc.constantFrom('a', ' ', '\n', '\r', 'é', '🙂'), maxLength: 30 })

function linesOf(bytes: Uint8Array, cuts: readonly number[], breaks: Breaks): string[] {
  const out: string[] = []
  const lines = new Lines(line => void out.push(line), breaks)
  const ends = [...cuts.map(n => n % (bytes.length + 1)), bytes.length].sort((a, b) => a - b)
  ends.forEach((end, i) => void lines.push(bytes.subarray(ends[i - 1] ?? 0, end)))
  lines.end()
  return out
}

const whole = (parts: string[]): string[] => (parts.at(-1) === '' ? parts.slice(0, -1) : parts)

holds('the same lines come out wherever the stream is cut, even inside a character or a line break', fc.property(text, fc.array(fc.nat(100), { maxLength: 6 }), (input, cuts) => {
  const bytes = Buffer.from(input)
  assert.deepEqual(linesOf(bytes, cuts, Breaks.Any), whole(input.split(/\r\n|\r|\n/)))
  assert.deepEqual(linesOf(bytes, cuts, Breaks.Newline), whole(input.split('\n')).map(l => l.replace(/\r$/, '').replaceAll('\r', ' ')))
}))

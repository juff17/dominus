import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after } from 'node:test'

import { fc, holds } from '../../tests/property.ts'
import { isRecord } from './json.ts'
import { readStateFile, updateStateFile, writeStateFile } from './state-file.ts'

const dir = mkdtempSync(join(tmpdir(), 'state-file-property-'))
const file = join(dir, 'a.json')
after(() => rmSync(dir, { recursive: true, force: true }))

const asIs = (v: unknown): unknown => v
const counts = (v: unknown): Record<string, unknown> => (isRecord(v) ? v : {})
const quiet = { warn: () => {} }

holds('any JSON value reads back as it was written, pretty or not', fc.property(fc.jsonValue({ stringUnit: 'binary' }), fc.boolean(), (value, pretty) => {
  writeStateFile(file, value, pretty)
  assert.deepEqual(readStateFile({ file, parse: asIs }), JSON.parse(JSON.stringify(value)))
  assert.deepEqual(readdirSync(dir), ['a.json'])
}))

const cutShort = fc.tuple(fc.jsonValue({ stringUnit: 'binary' }), fc.nat()).map(([value, at]) => {
  const text = Buffer.from(JSON.stringify(value))
  return text.subarray(0, at % (text.length + 1))
})

holds('a file with any bytes in it, or cut short, reads as a value or as nothing, and never throws', fc.property(fc.oneof(fc.uint8Array(), cutShort), bytes => {
  writeFileSync(file, bytes)
  assert.ok(isRecord(readStateFile({ file, parse: counts, log: quiet })))
}))

const change = fc.record({ key: fc.constantFrom('a', 'b', 'c'), by: fc.integer({ min: 1, max: 9 }) })

holds('updates one after another keep every change', fc.property(fc.array(change, { maxLength: 8 }), changes => {
  rmSync(file, { force: true })
  const want: Record<string, number> = {}
  for (const { key, by } of changes) {
    want[key] = (want[key] ?? 0) + by
    updateStateFile({ file, parse: counts }, now => ({ ...now, [key]: Number(now[key] ?? 0) + by }))
  }
  assert.deepEqual(readStateFile({ file, parse: counts }), want)
}))

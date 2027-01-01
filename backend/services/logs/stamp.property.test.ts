import assert from 'node:assert/strict'

import { fc, holds } from '../../../tests/property.ts'
import { Cursor, readStamp } from './stamp.ts'

const SECOND = 1_000_000_000
const line = fc.record({ after: fc.constantFrom(0, 0, 1, 700, 0.4 * SECOND, 1.5 * SECOND), text: fc.constantFrom('up', 'down') })
const reconnect = fc.record({ at: fc.nat(12), back: fc.oneof(fc.nat(1000), fc.nat(3 * SECOND)) })

const stampAt = (nanos: number): string => `2026-12-20T12:00:${String(Math.floor(nanos / SECOND)).padStart(2, '0')}.${String(nanos % SECOND).padStart(9, '0')}Z`

holds('a stream that reconnects and replays its last lines gives each line exactly once', fc.property(fc.array(line, { maxLength: 12 }), fc.array(reconnect, { maxLength: 3 }), (lines, reconnects) => {
  let at = 0
  const log = lines.map(l => {
    at += l.after
    const stamp = readStamp(stampAt(at))
    assert.ok(stamp)
    return { at, stamp, text: l.text }
  })
  const cursor = new Cursor()
  const got: string[] = []
  const read = (from: number, to: number) => {
    for (const l of log.slice(from, to)) if (cursor.take(l.stamp, l.text) !== null) got.push(`${l.at} ${l.text}`)
  }
  let done = 0
  for (const r of [...reconnects].sort((a, b) => a.at - b.at)) {
    const to = Math.min(log.length, Math.max(done, r.at))
    read(done, to)
    done = to
    const newest = log[done - 1]?.at ?? 0
    const from = log.findIndex(l => l.at >= newest - r.back)
    cursor.rewind(Date.UTC(2026, 11, 20, 13))
    read(from < 0 ? done : from, done)
  }
  read(done, log.length)
  assert.deepEqual(got, log.map(l => `${l.at} ${l.text}`))
}))

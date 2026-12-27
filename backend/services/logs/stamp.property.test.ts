import assert from 'node:assert/strict'

import { fc, holds } from '../../../tests/property.ts'
import { Cursor, readStamp } from './stamp.ts'

const START = Date.parse('2026-12-20T12:00:00Z')
const line = fc.record({ after: fc.constantFrom(0, 0, 1, 400, 1500), text: fc.constantFrom('up', 'down') })
const reconnect = fc.record({ at: fc.nat(20), back: fc.nat(3000) })

holds('a stream that reconnects and replays its last lines gives each line exactly once', fc.property(fc.array(line, { maxLength: 12 }), fc.array(reconnect, { maxLength: 3 }), (lines, reconnects) => {
  let ms = START
  const log = lines.map(l => {
    ms += l.after
    const stamp = readStamp(new Date(ms).toISOString())
    assert.ok(stamp)
    return { stamp, text: l.text }
  })
  const cursor = new Cursor()
  const got: string[] = []
  const read = (from: number, to: number) => {
    for (const l of log.slice(from, to)) if (cursor.take(l.stamp, l.text) !== null) got.push(`${l.stamp.ms} ${l.text}`)
  }
  let done = 0
  for (const { at, back } of [...reconnects].sort((a, b) => a.at - b.at)) {
    const to = Math.min(log.length, Math.max(done, at))
    read(done, to)
    done = to
    const newest = log[done - 1]?.stamp.ms ?? START
    const from = log.findIndex(l => l.stamp.ms >= newest - back)
    cursor.rewind()
    read(from < 0 ? done : from, done)
  }
  read(done, log.length)
  assert.deepEqual(got, log.map(l => `${l.stamp.ms} ${l.text}`))
}))

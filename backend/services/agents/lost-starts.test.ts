import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

import { type Refused, createHolds } from '../../agents/holds.ts'
import { noteLostStarts } from './lost-starts.ts'

const root = mkdtempSync(join(tmpdir(), 'lost-starts-'))
after(() => rmSync(root, { recursive: true, force: true }))
const log = { info: () => {}, warn: () => {}, error: () => {} }

function dominusd(file: string) {
  const holds = createHolds({ now: () => 1, isTrusted: () => false, trust: () => {}, log })
  const notes: string[] = []
  const waits: (() => void)[] = []
  noteLostStarts({ holds, file, note: (title, message) => void notes.push(`${title}. ${message}`), later: run => void waits.push(run), log })
  const hold = (title: string, o: Partial<Refused> = {}) => holds.hold({ key: title, title, cwd: '/no/such/repo', isAuto: false, again: async () => ({ isOk: true, message: '' }), ...o })
  return { holds, notes, hold, wait: () => waits.splice(0).forEach(run => run()) }
}

test('a start that waited for trust when dominusd stopped is named in a note, once', () => {
  const file = join(root, 'named.json')
  const before = dominusd(file)
  before.hold('worker')
  before.hold('tester')
  const next = dominusd(file)
  assert.deepEqual(next.notes, [], 'one that starts by itself gets time to')
  const stoppedEarly = dominusd(file)
  stoppedEarly.wait()
  assert.deepEqual(stoppedEarly.notes, ['2 agents didn’t start. Dominus restarted before you trusted /no/such/repo, so these didn’t start: worker, tester. Start them again if you still want them.'])
  const last = dominusd(file)
  last.wait()
  assert.deepEqual(last.notes, [])
})

test('a start held again, started, trusted or dismissed is not called lost', async () => {
  const file = join(root, 'settled.json')
  const before = dominusd(file)
  before.hold('trusted', { cwd: '/no/other' })
  await before.holds.trust(before.holds.list()[0].id)
  before.hold('dismissed', { isAuto: true })
  before.holds.dismiss(before.holds.list()[0].id)
  for (const title of ['again', 'started']) before.hold(title)
  const next = dominusd(file)
  next.hold('again', { isAuto: true })
  next.holds.drop('started')
  next.wait()
  assert.deepEqual(next.notes, [])
  assert.deepEqual(next.holds.starts().map(s => s.title), ['again'])
})

test('an automatic start dismissed before a restart stays quiet after it, until you start it yourself or its repo is trusted', async () => {
  const file = join(root, 'dismissed.json')
  const before = dominusd(file)
  before.hold('monitor', { isAuto: true })
  before.holds.dismiss(before.holds.list()[0].id)
  const shown = (d: ReturnType<typeof dominusd>) => d.holds.list().flatMap(r => r.starts.map(s => s.title))
  const next = dominusd(file)
  next.hold('monitor', { isAuto: true })
  assert.deepEqual(shown(next), [])
  next.wait()
  assert.deepEqual(next.notes, [], 'a dismissed start is not a lost one')
  const third = dominusd(file)
  third.hold('monitor')
  assert.deepEqual(shown(third), ['monitor'])
  await third.holds.trust(third.holds.list()[0].id)
  const last = dominusd(file)
  last.hold('monitor', { isAuto: true })
  assert.deepEqual(shown(last), ['monitor'], 'the trust ended the dismissal')
})

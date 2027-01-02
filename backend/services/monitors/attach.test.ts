import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { row } from '../../settings/catalog.ts'
import { pullUrl } from '../../../tests/fixtures/names.ts'
import { ARMING_MS, type AttachOptions, UNTILS, WATCH_KEYS, attachLine, disarm, isArming, readAttached, recordAttached, untilOf, watchOf } from './attach.ts'
import type { RunRow } from './rows.ts'

const OPTIONS: AttachOptions = { watch: { pipeline: true, comments: true, rebase: true, ping: false }, until: 'merged', model: 'sonnet', effort: 'medium', brief: '' }

test('the defaults: everything but pings, until merged', () => {
  assert.equal(attachLine(OPTIONS), 'Attach options: watch pipeline, comments, rebase; until merged or closed.')
})

test('skipped parts, pings and another until; the brief isn’t on the line', () => {
  const o = { ...OPTIONS, watch: { pipeline: true, comments: false, rebase: false, ping: true }, until: 'pipeline' as const, brief: 'e2e:checkout is flaky' }
  assert.equal(attachLine(o), 'Attach options: watch pipeline; skip comments, rebase; ping on every comment; until the pipeline passes.')
  assert.equal(attachLine({ ...OPTIONS, watch: { pipeline: false, comments: false, rebase: false, ping: false }, until: '24h' }), 'Attach options: watch nothing; skip pipeline, comments, rebase; for 24 hours.')
})

test('records: written per PR, read back, old and broken ones left out', () => {
  const dir = mkdtempSync(join(tmpdir(), 'attach-'))
  try {
    const file = join(dir, 'monitors', 'attached.json')
    assert.deepEqual(readAttached(file), {}, 'none yet')
    const DAY = 86400e3
    recordAttached(['https://github.com/a/b/pull/1'], OPTIONS, 1000, file)
    const next = recordAttached(['https://github.com/a/b/pull/2'], { ...OPTIONS, until: '8h' }, 1000 + 31 * DAY, file)
    assert.deepEqual(Object.keys(next), ['https://github.com/a/b/pull/2'], 'a month-old record goes')
    assert.deepEqual(readAttached(file)['https://github.com/a/b/pull/2'], { ...OPTIONS, until: '8h', at: 1000 + 31 * DAY })
    const raw = JSON.parse(readFileSync(file, 'utf8'))
    writeFileSync(file, JSON.stringify({ ...raw, bad: { watch: 'all' } }))
    assert.deepEqual(Object.keys(readAttached(file)), ['https://github.com/a/b/pull/2'])
    const warned: unknown[] = []
    writeFileSync(file, '{ not json')
    assert.deepEqual(readAttached(file, { warn: (...a: unknown[]) => warned.push(a) }), {})
    assert.equal((warned[0] as unknown[])[0], 'attach records unreadable')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a PR whose monitor was just started is arming until the monitor shows, or a few minutes passed without one', () => {
  const at = 10 * ARMING_MS
  const attached = { [pullUrl(1)]: { ...OPTIONS, at } }
  const row = (startedAt: number, more = {}) => ({ url: pullUrl(1), m: { startedAt }, ...more }) as RunRow
  const isIt = (rows: RunRow[], now = at + 1000, url = pullUrl(1)) => isArming(url, attached, rows, now)
  assert.equal(isIt([]), true)
  assert.equal(isIt([row(1), row(at + 500, { standIn: 'gone' })]), true, 'a monitor from before, or a proposal left by one, is not the new one')
  assert.equal(isIt([row(at + 500)]), false)
  assert.equal(isIt([], at + ARMING_MS), false)
  assert.equal(isIt([], at + 1000, pullUrl(2)), false)
})

test('stopping a PR’s new monitor ends the wait for it but keeps its record, and stopping an older one doesn’t', () => {
  const dir = mkdtempSync(join(tmpdir(), 'attach-'))
  try {
    const file = join(dir, 'attached.json')
    const at = 10 * ARMING_MS
    const now = at + 60_000
    const d = { attached: recordAttached([pullUrl(1), pullUrl(2)], OPTIONS, at, file) }
    const quiet = { warn: () => {} }
    disarm(d, [pullUrl(1)], at - ARMING_MS, quiet, now, file)
    assert.equal(isArming(pullUrl(1), d.attached, [], now), true)
    disarm(d, [`${pullUrl(1)}/`], at + 500, quiet, now, file)
    assert.deepEqual([1, 2].map(n => isArming(pullUrl(n), d.attached, [], now)), [false, true])
    assert.deepEqual(Object.keys(readAttached(file)), [pullUrl(1), pullUrl(2)])
    assert.equal(isArming(pullUrl(1), recordAttached([pullUrl(1)], OPTIONS, now, file), [], now + 1), true, 'added again')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Settings › Monitors’ Watch by default and Until are the drawer’s toggles and untils', () => {
  assert.deepEqual(row('monitors.watch').choices.map(c => c.value), [...WATCH_KEYS])
  assert.deepEqual(row('monitors.until').choices.map(c => c.value), [...UNTILS])
  assert.deepEqual(watchOf(row('monitors.watch').default), OPTIONS.watch)
  assert.deepEqual(watchOf(['ping']), { pipeline: false, comments: false, rebase: false, ping: true })
  assert.equal(untilOf('8h'), '8h')
  assert.equal(untilOf('soon'), 'merged')
})

test('a PR whose monitor was started just before the clock was set back is not arming for good', () => {
  const at = 10_000_000
  assert.equal(isArming(pullUrl(1), { [pullUrl(1)]: { ...OPTIONS, at } }, [], at - 3_600_000), false)
})

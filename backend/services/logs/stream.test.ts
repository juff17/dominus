import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync, chmodSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import type { LogLine } from '../../core/logline.ts'
import { logger } from '../../core/log.ts'
import type { Streaming } from '../watchers/logs-stream.ts'
import { logHub } from './hub.ts'
import { parsePlace } from './place.ts'
import { Stream } from './stream.ts'
import { TIMING } from './world.ts'

const bin = mkdtempSync(join(tmpdir(), 'stream-bin-'))
after(() => rmSync(bin, { recursive: true, force: true }))
writeFileSync(join(bin, 'docker'), '#!/bin/sh\nexit 99\n')
chmodSync(join(bin, 'docker'), 0o755)
process.env.PATH = `${bin}:${process.env.PATH}`

const ID = 'a1'.padEnd(64, '0')
const stamp = (ms: number): string => new Date(ms).toISOString().replace('Z', '000000Z')

test('a burst bigger than what a stream keeps reaches every listener whole', async () => {
  const says: ((line: string) => void)[] = []
  const run = async (cmd: readonly string[]) =>
    cmd[1] === 'ps'
      ? { ok: true, out: `${[ID, 'proj-api-1', 'running', 'Up 2 hours', 'api:1', 'proj', 'api', '/srv', '1'].join('\t')}\n`, err: '', code: undefined }
      : { ok: true, out: `${ID}|running|2026-12-16T10:00:00Z|0|false|0\n`, err: '', code: undefined }
  const start = (_cmd: readonly string[], onLine: (line: string) => void): Streaming => {
    says.push(onLine)
    const proc = Object.assign(new EventEmitter(), { kill: () => true, stdout: null })
    return { proc, exited: new Promise(() => {}), ended: new Promise(() => {}), code: () => null, done: () => false } as unknown as Streaming
  }
  const timing = { ...TIMING, poll: 60_000, settle: 20, settleMost: 100, flush: 30 }
  const s = new Stream(parsePlace('local/proj/api'), { run, start, now: Date.now, log: logger('logs'), kubeconfig: () => '', contexts: () => [], timing } as never, () => null)
  const heard: LogLine[] = []
  s.listen(e => {
    if (e.type === 'lines') heard.push(...e.lines)
  })
  try {
    await s.settled()
    for (let i = 0; i < 50 && !says.length; i++) await sleep(10)
    const at = Date.now()
    for (let i = 0; i < 6000; i++) says[0]?.(`${stamp(at + i)} burst ${i}`)
    for (const end = Date.now() + 5000; heard.length < 6000 && Date.now() < end; ) await sleep(10)
    assert.deepEqual([heard.length, heard[0]?.text, s.lines.length], [6000, 'burst 0', 5000])
  } finally {
    s.close()
  }
})

test('a dead stream that was replaced does not take its replacement with it when its last reader leaves', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const run = async (cmd: readonly string[]) =>
    cmd[1] === 'ps'
      ? { ok: true, out: `${[ID, 'proj-api-1', 'running', 'Up 2 hours', 'api:1', 'proj', 'api', '/srv', '1'].join('\t')}\n`, err: '', code: undefined }
      : { ok: true, out: `${ID}|running|2026-12-16T10:00:00Z|0|false|0\n`, err: '', code: undefined }
  const start = (): Streaming => ({ proc: Object.assign(new EventEmitter(), { kill: () => true, stdout: null }), exited: new Promise(() => {}), ended: new Promise(() => {}), code: () => null, done: () => false }) as unknown as Streaming
  const hub = logHub({ run, start, now: Date.now, log: logger('logs'), kubeconfig: () => '', contexts: () => [], timing: { ...TIMING, poll: 60_000, linger: 30 } } as never, () => null)
  const place = parsePlace('local/proj/api')
  try {
    const a = hub.open(place, () => {})
    a.stream.isDead = true
    const b = hub.open(place, () => {})
    a.close()
    t.mock.timers.tick(30)
    assert.equal(hub.streamOf(place), b.stream)
  } finally {
    hub.close()
  }
})

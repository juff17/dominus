import assert from 'node:assert/strict'
import { readFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import type { Logger } from '../../../core/log.ts'
import { type Engine, engineProcess } from './engine-process.ts'
import { textOf } from './timed.ts'

const dir = mkdtempSync(join(tmpdir(), 'dictation-engine-'))
after(() => rmSync(dir, { recursive: true, force: true }))

const FAKE = `
const said = text => [{ text, from: 0, to: 1 }]
process.on('disconnect', () => process.exit(0))
process.on('message', m => {
  const clip = Buffer.from(m.pcm).toString('utf8')
  if (clip === 'crash') process.exit(3)
  if (clip === 'hang') return
  if (clip === 'pid') return process.send({ id: m.id, words: said(String(process.pid)) })
  if (clip === 'env') return process.send({ id: m.id, words: said(Object.keys(process.env).join(',')) })
  process.send(clip === 'fail' ? { id: m.id, err: 'bad audio' } : { id: m.id, words: said(clip + process.argv[2]) })
})
process.send({ isReady: true, ms: 1 })
`
const path = join(dir, 'fake.mjs')
writeFileSync(path, FAKE)
const none = () => {}
const log = { debug: none, info: none, warn: none, error: none, enabled: () => false } as unknown as Logger
const engine = (limitMs?: number) => engineProcess({ modelDir: () => '!', log, path: () => path, ...(limitMs ? { limitMs } : {}) })
const heardBy = async (e: Engine, clip: string) => textOf(await e.hear(Buffer.from(clip)))

test('a crash rejects what was waiting, and the next audio starts a new process', async () => {
  const e = engine()
  assert.equal(e.isUp(), false)
  assert.equal(await heardBy(e, 'hi'), 'hi!')
  await assert.rejects(e.hear(Buffer.from('crash')), /stopped/)
  assert.equal(await heardBy(e, 'again'), 'again!')
  e.stop('test')
  assert.equal(e.isUp(), false)
})

test('audio sent to a process that just died costs one try, before its exit is seen', async () => {
  const e = engine()
  const pid = Number(await heardBy(e, 'pid'))
  process.kill(pid, 'SIGKILL')
  for (const end = Date.now() + 5000; !/\) Z /.test(readFileSync(`/proc/${pid}/stat`, 'utf8')); ) if (Date.now() > end) assert.fail('the engine is still running')
  await assert.rejects(e.hear(Buffer.from('lost')))
  assert.equal(await heardBy(e, 'again'), 'again!')
  e.stop('test')
})

test('one bad clip leaves the process up', async () => {
  const e = engine()
  await assert.rejects(e.hear(Buffer.from('fail')), /bad audio/)
  assert.equal(e.isUp(), true)
  e.stop('test')
})

test('a hung engine is killed', async () => {
  const e = engine(300)
  await assert.rejects(e.hear(Buffer.from('hang')), /hung/)
  assert.equal(e.isUp(), false)
})

test('the engine gets none of dominusd’s secrets', async () => {
  process.env.SOME_TOKEN = 'x'
  const e = engine()
  assert.doesNotMatch(await heardBy(e, 'env'), /TOKEN/)
  e.stop('test')
  delete process.env.SOME_TOKEN
})

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import type { Logger } from '../../../core/log.ts'
import { ModelState, speechModel } from './model.ts'

const dir = mkdtempSync(join(tmpdir(), 'dictation-model-'))
const none = () => {}
const log = { debug: none, info: none, warn: none, error: none, enabled: () => false } as unknown as Logger
let bytes: Buffer
let url = ''
let downloads = 0
const server = createServer((_req, res) => void (downloads++, res.end(bytes)))

before(async () => {
  const src = join(dir, 'src', 'm')
  mkdirSync(src, { recursive: true })
  for (const f of ['encoder.int8.onnx', 'decoder.int8.onnx', 'joiner.int8.onnx', 'tokens.txt']) writeFileSync(join(src, f), f)
  execFileSync('tar', ['-cjf', join(dir, 'm.tar.bz2'), '-C', join(dir, 'src'), 'm'])
  bytes = readFileSync(join(dir, 'm.tar.bz2'))
  await new Promise<void>(r => void server.listen(0, '127.0.0.1', r))
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/m`
})
after(() => {
  server.close()
  rmSync(dir, { recursive: true, force: true })
})

const archive = (sha256 = createHash('sha256').update(bytes).digest('hex')) => ({ name: 'm', url, sha256, bytes: bytes.length })

test('the model downloads once, unpacks and leaves nothing behind', async () => {
  const root = join(dir, 'good')
  const m = speechModel({ log, root, archive: archive() })
  assert.equal(m.view().state, ModelState.Missing)
  const first = m.install()
  assert.equal(m.view().state, ModelState.Downloading)
  assert.equal(m.install(), first)
  await first
  assert.deepEqual(m.view(), { state: ModelState.Ready, percent: 100, err: '' })
  assert.deepEqual(readdirSync(root), ['m'])
})

test('a download with another sha256 is never unpacked, and can be tried again', async () => {
  const root = join(dir, 'bad')
  const m = speechModel({ log, root, archive: archive('0'.repeat(64)) })
  const before = downloads
  await m.install()
  assert.equal(m.view().state, ModelState.Failed)
  assert.match(m.view().err, /sha256/)
  assert.equal(m.isReady(), false)
  assert.equal(existsSync(join(root, '.download')), false)
  await m.install()
  assert.deepEqual([m.view().state, downloads - before], [ModelState.Failed, 2])
})

test('a download is under way until it ends, well or not', async () => {
  await Promise.all([undefined, '0'.repeat(64)].map(async sha256 => {
    const m = speechModel({ log, root: join(dir, `way-${sha256}`), archive: archive(sha256) })
    assert.equal(m.isInstalling(), false)
    const end = m.install()
    assert.equal(m.isInstalling(), true)
    await end
    assert.equal(m.isInstalling(), false)
  }))
})

test('a download cut off by a stop says so until it is tried again, and its files go', async () => {
  const root = join(dir, 'cut')
  const part = join(root, '.download')
  mkdirSync(join(part, 'm'), { recursive: true })
  writeFileSync(join(part, 'model.tar.bz2'), bytes.subarray(0, 20))
  writeFileSync(join(part, 'm', 'tokens.txt'), 'half')
  for (const start of ['the next start', 'the one after']) {
    const { view } = speechModel({ log, root, archive: archive() })
    assert.deepEqual(view(), { state: ModelState.Failed, percent: 0, err: 'Dominus stopped before it was done.' }, start)
    assert.deepEqual(readdirSync(root, { recursive: true }), ['.download'], start)
  }
  const m = speechModel({ log, root, archive: archive() })
  await m.install()
  assert.equal(m.view().state, ModelState.Ready)
  assert.deepEqual(readdirSync(root), ['m'])
})

test('a stop after the model was in place leaves it ready, without the rest of the download', async () => {
  const root = join(dir, 'late')
  await speechModel({ log, root, archive: archive() }).install()
  mkdirSync(join(root, '.download'))
  assert.equal(speechModel({ log, root, archive: archive() }).view().state, ModelState.Ready)
  assert.deepEqual(readdirSync(root), ['m'])
})

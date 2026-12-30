import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Notice } from './notices.ts'
import { newerRelease, oneAtATime, pluginVersion, skewStep, watchReleases } from './updates.ts'

const latest = (body: unknown, status = 200) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch

test('a newer release is named; the same, an older or a broken one is not', async () => {
  const sha256 = 'f'.repeat(64)
  const url = 'https://github.com/acme/dominus/releases/download/v2.2.0/dominus-2.2.0-linux-x64.tar.gz'
  assert.equal(await newerRelease('2.1.0', latest({ version: '2.2.0', url, sha256 })), '2.2.0')
  assert.equal(await newerRelease('2.2.0', latest({ version: '2.2.0', url, sha256 })), null)
  assert.equal(await newerRelease('2.3.0', latest({ version: '2.2.0', url, sha256 })), null)
  await assert.rejects(newerRelease('2.1.0', latest({ version: '2.2.0' })), /isn't a release description/)
  await assert.rejects(newerRelease('2.1.0', latest({}, 404)), /answered 404/)
})

test('a release made while the app sat in the tray is found by the next check', async t => {
  const dev = process.env.DOMINUS_DEV
  process.env.DOMINUS_DEV = ''
  const body = (version: string) => ({ version, url: `https://github.com/acme/dominus/releases/download/v${version}/dominus-${version}-linux-x64.tar.gz`, sha256: 'f'.repeat(64) })
  let out = '2.1.0'
  const said: Notice[] = []
  const releases = watchReleases('2.1.0', n => said.push(n), ((...a) => latest(body(out))(...a)) as typeof fetch)
  t.after(() => {
    releases.stop()
    if (dev === undefined) delete process.env.DOMINUS_DEV
    else process.env.DOMINUS_DEV = dev
  })
  await releases.check()
  assert.deepEqual(said, [])
  out = '2.2.0'
  await releases.check()
  assert.deepEqual(said, [{ kind: 'update', version: '2.2.0' }])
})

test('a mismatched dominusd is restarted once, then shown', () => {
  assert.equal(skewStep('2.1.0', '2.1.0', false), 'same')
  assert.equal(skewStep('2.1.0', '', false), 'same', 'an old dominusd says no build: nothing to compare')
  assert.equal(skewStep('2.1.0', '2.0.0', false), 'restart')
  assert.equal(skewStep('2.1.0', '2.0.0', true), 'notice')
})

test('a connection that arrives while the version check runs is checked after it, once however many there were', async () => {
  const ends: (() => void)[] = []
  const check = oneAtATime(() => new Promise<void>(r => void ends.push(r)))
  const first = check()
  await check()
  await check()
  assert.equal(ends.length, 1, 'never two at once')
  ends[0]?.()
  await new Promise(setImmediate)
  assert.equal(ends.length, 2)
  ends[1]?.()
  await first
  assert.equal(ends.length, 2)
})

test('the dominus plugin Claude Code installed for the user, from installed_plugins.json', () => {
  const list = { plugins: { 'dominus@dominus': [{ scope: 'project', version: '1.0.0' }, { scope: 'user', version: '2.1.0' }] } }
  assert.equal(pluginVersion(JSON.stringify(list)), '2.1.0')
  assert.equal(pluginVersion(JSON.stringify({ plugins: {} })), '')
  assert.equal(pluginVersion('not json'), '')
})

test('a plugins file of the wrong shape names no version', () => {
  for (const text of ['null', '[]', '{"plugins":null}', '{"plugins":{"dominus@dominus":{}}}', '{"plugins":{"dominus@dominus":[null,{"version":[1]}]}}']) assert.equal(pluginVersion(text), '', text)
})

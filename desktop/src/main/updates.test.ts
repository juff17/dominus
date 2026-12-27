import assert from 'node:assert/strict'
import { test } from 'node:test'
import { newerRelease, pluginVersion, skewStep } from './updates.ts'

const latest = (body: unknown, status = 200) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch

test('a newer release is named; the same, an older or a broken one is not', async () => {
  const sha256 = 'f'.repeat(64)
  const url = 'https://github.com/juff17/dominus/releases/download/v2.2.0/dominus-2.2.0-linux-x64.tar.gz'
  assert.equal(await newerRelease('2.1.0', latest({ version: '2.2.0', url, sha256 })), '2.2.0')
  assert.equal(await newerRelease('2.2.0', latest({ version: '2.2.0', url, sha256 })), null)
  assert.equal(await newerRelease('2.3.0', latest({ version: '2.2.0', url, sha256 })), null)
  await assert.rejects(newerRelease('2.1.0', latest({ version: '2.2.0' })), /isn't a release description/)
  await assert.rejects(newerRelease('2.1.0', latest({}, 404)), /answered 404/)
})

test('a mismatched dominusd is restarted once, then shown', () => {
  assert.equal(skewStep('2.1.0', '2.1.0', false), 'same')
  assert.equal(skewStep('2.1.0', '', false), 'same', 'an old dominusd says no build: nothing to compare')
  assert.equal(skewStep('2.1.0', '2.0.0', false), 'restart')
  assert.equal(skewStep('2.1.0', '2.0.0', true), 'notice')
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

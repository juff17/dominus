import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { installRoot } from '../core/paths.ts'
import {
  appCommand,
  compareVersions,
  currentDir,
  currentName,
  installedReleases,
  isNewer,
  kept,
  parseLatest,
  parseVersion,
  previousRelease,
  readVersion,
  resolveUse,
  toPrune,
} from './layout.ts'

const box = mkdtempSync(join(tmpdir(), 'release-layout-'))
after(() => rmSync(box, { recursive: true, force: true }))

test('versions compare by number, not as text, and a v prefix is fine', () => {
  assert.deepEqual(parseVersion('v2.10.3'), [2, 10, 3])
  assert.equal(parseVersion('2.1'), null)
  assert.equal(parseVersion('dev'), null)
  assert.ok(compareVersions('2.10.0', '2.9.9') > 0)
  assert.equal(compareVersions('2.1.0', 'v2.1.0'), 0)
  assert.ok(isNewer('2.1.1', '2.1.0'))
  assert.ok(!isNewer('2.1.0', '2.1.0'))
  assert.ok(isNewer('2.1.0', ''), 'anything beats nothing installed')
  assert.ok(!isNewer('nonsense', '2.1.0'))
})

test('latest.json: a version, an https url and a sha256, or nothing', () => {
  const sha256 = 'a'.repeat(64)
  const ok = { version: 'v2.1.0', url: 'https://github.com/x/y.tar.gz', sha256 }
  assert.deepEqual(parseLatest(ok), { version: '2.1.0', url: ok.url, sha256 })
  assert.equal(parseLatest({ ...ok, url: 'http://github.com/x' }), null, 'never plain http')
  assert.equal(parseLatest({ ...ok, sha256: 'abc' }), null)
  assert.equal(parseLatest({ ...ok, version: 'latest' }), null)
  assert.equal(parseLatest(null), null)
  assert.equal(parseLatest('2.1.0'), null)
})

test('dominus use: release is the newest installed, dev the checkout, a version itself', () => {
  const releases = ['2.10.0', '2.9.1', '2.1.0']
  assert.equal(resolveUse('release', releases), '2.10.0')
  assert.equal(resolveUse('dev', releases), 'dev')
  assert.equal(resolveUse('v2.9.1', releases), '2.9.1')
  assert.equal(resolveUse('3.0.0', releases), null)
  assert.equal(resolveUse('release', []), null)
})

test('rollback goes to the newest release older than the one in use; from dev, to the newest', () => {
  const releases = ['2.3.0', '2.2.0', '2.1.0']
  assert.equal(previousRelease(releases, '2.3.0'), '2.2.0')
  assert.equal(previousRelease(releases, '2.1.0'), null)
  assert.equal(previousRelease(releases, 'dev'), '2.3.0')
})

test('kept: the one in use and the newest other, so a rollback keeps the release it left', () => {
  assert.deepEqual([...kept(['2.3.0', '2.2.0', '2.1.0'], '2.3.0')], ['2.3.0', '2.2.0'])
  assert.deepEqual([...kept(['2.3.0', '2.2.0', '2.1.0'], '2.2.0')], ['2.2.0', '2.3.0'])
  assert.deepEqual([...kept(['2.3.0', '2.2.0'], 'dev')], ['dev', '2.3.0'])
})

test('pruning keeps what it is told and dev, and takes leftovers of a failed unpack too', () => {
  assert.deepEqual(toPrune(['2.3.0', '2.2.0', '2.1.0', 'dev', '.unpack-x', '2.1.0.replaced-1'], new Set(['2.3.0', '2.2.0'])), ['2.1.0', '.unpack-x', '2.1.0.replaced-1'])
})

test('the install on disk: current, the releases in versions/, and which is which', () => {
  const root = join(box, 'install')
  for (const v of ['2.1.0', '2.10.0', '2.9.0']) {
    mkdirSync(join(root, 'versions', v), { recursive: true })
    writeFileSync(join(root, 'versions', v, 'VERSION'), `${v}\n`)
  }
  const checkout = join(box, 'checkout')
  mkdirSync(join(checkout, '.git'), { recursive: true })
  symlinkSync(checkout, join(root, 'versions', 'dev'))
  mkdirSync(join(root, 'versions', '.unpack-1'))
  assert.deepEqual(installedReleases(root), ['2.10.0', '2.9.0', '2.1.0'], 'newest first, dev and leftovers out')
  assert.equal(currentName(root), null, 'nothing in use yet')
  symlinkSync(join('versions', '2.9.0'), join(root, 'current'))
  assert.equal(currentName(root), '2.9.0')
  assert.equal(readVersion(currentDir(root) ?? ''), '2.9.0')
  assert.equal(readVersion(join(box, 'none')), '')
  assert.equal(installRoot({ HOME: '/h' }), '/h/.local/share/dominus')
  assert.equal(installRoot({ HOME: '/h', DOMINUS_HOME: '/x' }), '/x')
})

test('the app: a release runs its own Electron, a checkout the one npm installed', () => {
  const checkout = join(box, 'checkout')
  assert.deepEqual(appCommand(checkout), { cmd: join(checkout, 'desktop', 'node_modules', 'electron', 'dist', 'electron'), args: [join(checkout, 'desktop')] })
  const release = join(box, 'install', 'versions', '2.9.0')
  assert.deepEqual(appCommand(release), { cmd: join(release, 'desktop', 'electron', 'electron'), args: [join(release, 'desktop', 'app')] })
})

test('a release description’s version loses the space around it', () => {
  assert.equal(parseLatest({ version: ' v1.2.3\n', url: 'https://a.dev/x', sha256: 'a'.repeat(64) })?.version, '1.2.3')
})

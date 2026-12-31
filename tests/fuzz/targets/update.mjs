import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { REPO } from '../../harness.mjs'
import { unclean } from '../clean.mjs'
import { fromDesktop } from '../desktop.mjs'
import { script } from '../gap.mjs'
import { bent, brokenJson, mutated, text, value } from '../junk.mjs'

const UNPACK_CHANCE = 0.03
const INSTALL_CHANCE = 0.004
const QUICK_MS = 2000
const SPAWN_MS = 20_000
const VERSION = /^\d+\.\d+\.\d+$/
const VERSIONS = ['1.2.3', 'v1.2.3', '1.2.3\n', '../../evil', '..', '', '/tmp/x', '1.2', 'dev', '1.2.3/../../x', '01.2.3', '1.10.0', '99999999999999999999.0.0']
const CHANGELOG = '# Changelog\n\n## [1.3.0] - 2026-12-01\n\n### New\n- a\n\n### Internal\n- b\n\n## [1.2.3] - 2026-11-01\n\n- c\n'
const APT = 'Package: tmux\nVersion: 3.6-1\nInstalled-Size: 1200\nSize: 420000\n'
const LATEST = { version: '1.3.0', url: 'https://github.com/acme/dominus/releases/download/v1.3.0/dominus.tar.gz', sha256: 'a'.repeat(64) }
const BLOCK = 512
const HOME_IN = 'one/two/three/home'

/** @typedef {{ name: string, body?: string, link?: string, type?: string }} Entry */

/** @param {Entry} e */
function entry({ name, body = '', link = '', type = '0' }) {
  const head = Buffer.alloc(BLOCK)
  head.write(name.slice(0, 99), 0)
  head.write('0000755\0', 100)
  head.write('0000000\0', 108)
  head.write('0000000\0', 116)
  head.write(`${Buffer.byteLength(body).toString(8).padStart(11, '0')}\0`, 124)
  head.write('00000000000\0', 136)
  head.write('        ', 148)
  head.write(type, 156)
  head.write(link.slice(0, 99), 157)
  head.write('ustar\0' + '00', 257)
  head.write(`${head.reduce((n, b) => n + b, 0).toString(8).padStart(6, '0')}\0 `, 148)
  const data = Buffer.alloc(Math.ceil(Buffer.byteLength(body) / BLOCK) * BLOCK)
  data.write(body)
  return Buffer.concat([head, data])
}
const tarball = entries => gzipSync(Buffer.concat([...entries.map(entry), Buffer.alloc(BLOCK * 2)]))

const numbers = v => (/^v?(\d+)\.(\d+)\.(\d+)$/.exec(v.trim()) ?? []).slice(1).map(Number)
const isOlder = (a, b) => {
  const [x, y] = [numbers(a), numbers(b)]
  const at = x.findIndex((n, i) => n !== y[i])
  return x.length === 3 && y.length === 3 && at >= 0 && x[at] < y[at]
}

export async function open(root) {
  const { compareVersions, isNewer, kept, parseLatest, parseVersion, previousRelease, resolveUse, toPrune } = await import('../../../backend/release/layout.ts')
  const { unpack } = await import('../../../backend/release/cli.ts')
  const { fetchReleaseNotes, releasesBetween } = await fromDesktop('main/releasenotes.ts')
  const { newerRelease, pluginVersion } = await fromDesktop('main/updates.ts')
  const { meet } = await fromDesktop('main/meeting.ts')
  const { parseAptShow } = await import('../../../install/walkthrough/plan.ts')
  const { loadAnswers } = await import('../../../install/walkthrough/answers.ts')
  const outer = join(root, 'updates')
  const home = join(outer, HOME_IN)
  const getScript = script(join(REPO, 'install/get.sh'), join(root, 'tmp'))
  const work = join(root, 'work')
  const notes = { latest: 0, versions: 0, changelog: 0, installer: 0, unpack: 0, install: 0 }
  let shown = ''
  let limit = QUICK_MS

  const answer = body => /** @type {any} */ (async () => ({ ok: true, status: 200, json: async () => JSON.parse(body), text: async () => body }))

  async function latest(r) {
    notes.latest++
    const raw = r.chance(0.6) ? { ...LATEST, [r.pick(['version', 'url', 'sha256'])]: r.chance(0.5) ? r.pick([...VERSIONS, 'http://a.dev', 'https://a.dev', 'file:///x', 'A'.repeat(64)]) : value(r) } : mutated(r, LATEST, 0.3)
    shown = JSON.stringify(raw)
    const got = parseLatest(raw)
    if (got && (!VERSION.test(got.version) || !got.url.startsWith('https://') || !/^[0-9a-f]{64}$/.test(got.sha256))) return `took ${JSON.stringify(got)} for a release`
    try {
      const newer = await newerRelease('1.2.3', answer(brokenJson(r, shown)))
      if (newer !== null && !VERSION.test(newer)) return `offers ${JSON.stringify(newer)} as an update`
    } catch (err) {
      if (err instanceof TypeError || err instanceof RangeError) throw err
    }
    return unclean(got)
  }

  function versions(r) {
    notes.versions++
    const names = Array.from({ length: r.int(5) }, () => (r.chance(0.7) ? r.pick(VERSIONS) : text(r)))
    const current = r.pick([...names, 'dev', '1.2.3'])
    shown = JSON.stringify({ names, current })
    const releases = names.filter(n => parseVersion(n) !== null).sort((a, b) => compareVersions(b, a))
    if (toPrune(names, kept(releases, current)).includes(current)) return 'removes the version in use'
    const back = previousRelease(releases, current)
    if (back !== null && current !== 'dev' && !isOlder(back, current)) return 'rolls back to a version that is not older'
    const want = r.pick([...VERSIONS, 'release', text(r)])
    const use = resolveUse(want, releases)
    if (use !== null && use !== 'dev' && !releases.includes(use)) return `uses ${JSON.stringify(use)}, which is not installed`
    if (isNewer(want, want)) return `${JSON.stringify(want)} is newer than itself`
    const app = { build: want, api: 2, inUse: r.pick([want, current]), isCheckout: r.chance(0.3), code: '', startedOn: '', hasReplaced: r.chance(0.5) }
    const meeting = meet(app, { build: current, api: r.pick([1, 2, Number.NaN]), code: '' })
    if (meeting === 'replace' && !isOlder(current, want)) return 'replaces a backend that is not older'
    return typeof meeting === 'string' ? '' : 'does nothing with two versions'
  }

  async function changelog(r) {
    notes.changelog++
    const said = bent(r, CHANGELOG, ['## [', '] - ', '1.2.4', '### Internal\n', '\n', '### '])
    shown = said
    const got = releasesBetween(said, r.pick(['1.2.0', '', 'x']), r.pick(['1.3.0', '9.9.9']))
    if (got.some(x => !VERSION.test(x.version))) return 'release notes for no version'
    try {
      await fetchReleaseNotes('1.2.0', '1.3.0', answer(said))
    } catch (err) {
      if (err instanceof TypeError || err instanceof RangeError) throw err
    }
    return unclean(got)
  }

  function installer(r) {
    notes.installer++
    const plugins = { plugins: { 'dominus@dominus': [{ scope: 'user', version: '1.2.3' }] } }
    shown = brokenJson(r, JSON.stringify(mutated(r, plugins, 0.2)))
    if (typeof pluginVersion(shown) !== 'string') return 'a plugin version that is no text'
    const file = join(work, 'answers.json')
    const answers = brokenJson(r, JSON.stringify(mutated(r, { folder: '~', desktop: true, terminal: 'ghostty' }, 0.2)))
    writeFileSync(file, answers)
    loadAnswers(file)
    return unclean(parseAptShow(bent(r, APT, ['\n', ': ', 'Size', '1e999'])))
  }

  function release(r, version) {
    const at = r.pick(['../../escaped', '/escaped', 'x/../../../escaped', 'link/escaped', 'ok'])
    /** @type {Entry[]} */
    const entries = [{ name: 'd/VERSION', body: version }, { name: 'd/install.sh', body: `#!/bin/sh\ntouch ${join(work, 'installed')}\n` }, ...(r.chance(0.5) ? [{ name: 'd/link', link: r.pick([work, '../../..']), type: '2' }] : []), ...(r.chance(0.5) ? [{ name: `d/${at}`, body: 'x' }] : [])]
    shown = JSON.stringify(entries)
    return r.chance(0.9) ? tarball(entries) : Buffer.from(bent(r, 'not a tarball'))
  }

  const namesIn = dir => (existsSync(dir) ? readdirSync(dir).sort() : [])
  const around = () => [root, work, ...HOME_IN.split('/').map((_, n, all) => join(outer, ...all.slice(0, n + 1))), outer].map(namesIn).join('|')

  function unpacked(r) {
    notes.unpack++
    rmSync(outer, { recursive: true, force: true })
    mkdirSync(join(home, 'versions'), { recursive: true })
    const file = join(root, 'tmp', 'release.tar.gz')
    writeFileSync(file, release(r, r.chance(0.8) ? r.pick(VERSIONS) : text(r)))
    const was = around()
    let version = ''
    try {
      version = unpack(file, home)
    } catch (err) {
      if (err instanceof TypeError || err instanceof RangeError) throw err
    }
    if (around() !== was) return 'unpacking wrote outside the versions folder'
    if (version && !VERSION.test(version)) return `installed a version called ${JSON.stringify(version)}`
    const odd = readdirSync(join(home, 'versions')).find(n => n !== version)
    return odd === undefined ? '' : `left ${JSON.stringify(basename(odd))} behind`
  }

  function installed(r) {
    notes.install++
    rmSync(outer, { recursive: true, force: true })
    mkdirSync(home, { recursive: true })
    const version = r.chance(0.6) ? '1.2.3' : r.pick(VERSIONS)
    const data = release(r, version)
    const sum = createHash('sha256').update(data).digest('hex')
    const isWhole = r.chance(0.5)
    const file = join(root, 'tmp', 'served')
    writeFileSync(file, data)
    writeFileSync(join(root, 'tmp', 'latest'), JSON.stringify({ version: r.chance(0.7) ? version : '1.2.3', url: r.chance(0.7) ? 'https://a.dev/x' : r.pick(['http://a.dev/x', '$(touch x)']), sha256: isWhole ? sum : 'b'.repeat(64) }, null, 2))
    writeFileSync(join(root, 'bin', 'curl'), `#!/bin/sh\nfor last; do :; done\nout=''\nwhile [ $# -gt 1 ]; do [ "$1" = -o ] && out=$2; shift; done\nif [ -n "$out" ]; then cp ${file} "$out"; else cat ${join(root, 'tmp', 'latest')}; fi\n`, { mode: 0o755 })
    const ran = spawnSync('bash', [getScript], { cwd: work, encoding: 'utf8', timeout: 20_000, env: { ...process.env, NODE_OPTIONS: '', DOMINUS_HOME: home } })
    const isDone = existsSync(join(work, 'installed'))
    rmSync(join(work, 'installed'), { force: true })
    shown = `${shown}\n${ran.stderr}`
    if (ran.signal) return 'the installer never ended'
    if (isDone && (!isWhole || !VERSION.test(version.trimEnd()))) return 'the installer ran a download that is not the release it asked for'
    return readdirSync(work).some(n => n !== 'answers.json') ? `the installer left ${readdirSync(work).join(', ')}` : ''
  }

  return {
    shown: () => shown,
    limitMs: () => limit,
    notes: () => notes,
    run: async r => {
      const pick = r.next()
      const kind = pick < INSTALL_CHANCE ? installed : pick < INSTALL_CHANCE + UNPACK_CHANCE ? unpacked : r.pick([latest, versions, changelog, installer])
      limit = kind === installed || kind === unpacked ? SPAWN_MS : QUICK_MS
      return (await kind(r)) || null
    },
  }
}

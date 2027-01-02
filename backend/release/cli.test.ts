import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { once } from 'node:events'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, test } from 'node:test'
import { unpack } from './cli.ts'

const CLI = join(import.meta.dirname, 'cli.ts')
const box = mkdtempSync(join(tmpdir(), 'release-cli-'))
after(() => rmSync(box, { recursive: true, force: true }))

function release(version: string): string {
  const src = join(box, 'src', version, `dominus-${version}`)
  mkdirSync(join(src, 'backend'), { recursive: true })
  writeFileSync(join(src, 'VERSION'), `${version}\n`)
  const tarball = join(box, 'src', `dominus-${version}-linux-x64.tar.gz`)
  const r = spawnSync('tar', ['-czf', tarball, '-C', join(box, 'src', version), `dominus-${version}`])
  assert.equal(r.status, 0, String(r.stderr))
  return tarball
}

function pidFileOf(env: Record<string, string>, name: 'desktopPid'): string {
  const path = spawnSync(process.execPath, ['-e', `import(${JSON.stringify(join(import.meta.dirname, '..', 'core', 'contract.ts'))}).then(c => process.stdout.write(c.file('${name}')))`], { env, encoding: 'utf8' }).stdout
  mkdirSync(dirname(path), { recursive: true })
  return path
}

async function written(path: string): Promise<string> {
  for (const end = Date.now() + 10_000; ; ) {
    const text = existsSync(path) ? readFileSync(path, 'utf8') : ''
    if (text) return text
    if (Date.now() > end) assert.fail(`${path} was never written`)
    await new Promise(r => setTimeout(r, 50))
  }
}

function dominus(env: Record<string, string>, ...args: string[]) {
  return spawnSync(process.execPath, [CLI, ...args], { env, encoding: 'utf8', timeout: 30_000 })
}

function world() {
  const home = mkdtempSync(join(box, 'home-'))
  const root = join(home, '.local', 'share', 'dominus')
  const runtime = join(home, 'run')
  mkdirSync(runtime)
  const log = join(home, 'claude.log')
  const claude = join(home, 'claude')
  writeFileSync(claude, `#!/bin/sh\necho "$*" >> "${log}"\n`)
  chmodSync(claude, 0o755)
  const env = {
    PATH: process.env.PATH ?? '/usr/bin:/bin',
    HOME: home,
    DOMINUS_HOME: root,
    XDG_RUNTIME_DIR: runtime,
    XDG_STATE_HOME: join(home, 'state'),
    AGENT_HUB_CLAUDE: claude,
    AGENT_HUB_LOG_DIR: join(home, 'logs'),
    DOMINUS_LATEST_URL: 'http://127.0.0.1:9/latest.json',
  }
  return { home, root, env, log }
}

test('install, use, rollback: current moves, the plugins are refreshed, older versions go', () => {
  const { root, env, log } = world()
  let r = dominus(env, 'install', release('2.1.0'))
  assert.equal(r.status, 0, r.stderr + r.stdout)
  assert.equal(readlinkSync(join(root, 'current')), join('versions', '2.1.0'))
  assert.match(r.stdout, /installed 2\.1\.0/)
  assert.match(r.stdout, /desktop app: the desktop app isn’t installed/)
  assert.deepEqual(readFileSync(log, 'utf8').trim().split('\n'), [
    `plugin marketplace add ${join(root, 'current')}`,
    'plugin update dominus@dominus --scope user',
    'plugin update diagram-pane@dominus --scope user',
  ], 'An update adds the marketplace again, never updates it. Claude Code saves the path a session’s --settings names, and adding it puts current back.')

  for (const v of ['2.2.0', '2.3.0']) assert.equal(dominus(env, 'install', release(v)).status, 0)
  assert.equal(readlinkSync(join(root, 'current')), join('versions', '2.3.0'))
  assert.ok(!existsSync(join(root, 'versions', '2.1.0')), 'only the one in use and the one before stay')
  assert.ok(existsSync(join(root, 'versions', '2.2.0')))

  r = dominus(env, 'rollback')
  assert.equal(r.status, 0, r.stderr)
  assert.equal(readlinkSync(join(root, 'current')), join('versions', '2.2.0'))

  r = dominus(env, 'use', 'release')
  assert.equal(r.status, 0, r.stderr)
  assert.equal(readlinkSync(join(root, 'current')), join('versions', '2.3.0'))

  r = dominus(env, 'use', 'dev')
  assert.equal(r.status, 1)
  assert.match(r.stderr, /no checkout is linked/)

  r = dominus(env, 'use', '9.9.9')
  assert.equal(r.status, 1)
  assert.match(r.stderr, /9\.9\.9 isn’t installed \(installed: 2\.3\.0, 2\.2\.0\)/)
})

test('dominus on its own opens the version in use and never looks for an update', async t => {
  const { root, env, log } = world()
  assert.equal(dominus(env, 'install', release('2.1.0')).status, 0)
  rmSync(log)
  const asked: string[] = []
  const server = createServer((req, res) => {
    asked.push(req.url ?? '')
    res.end(JSON.stringify({ version: '2.2.0', url: 'https://127.0.0.1:9/x.tar.gz', sha256: 'f'.repeat(64) }))
  })
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
  t.after(() => server.close())
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/latest.json`
  const child = spawn(process.execPath, [CLI], { env: { ...env, DOMINUS_LATEST_URL: url }, stdio: ['ignore', 'pipe', 'pipe'] })
  let out = ''
  child.stdout.on('data', d => (out += d))
  child.stderr.on('data', d => (out += d))
  await new Promise(r => child.once('close', r))
  assert.match(out, /the desktop app isn’t installed/)
  assert.deepEqual(asked, [])
  assert.equal(readlinkSync(join(root, 'current')), join('versions', '2.1.0'))
  assert.ok(!existsSync(log), 'the plugins are left alone')
})

test('update refuses in dev mode, and says why when it cannot reach GitHub', () => {
  const { root, env, home } = world()
  const checkout = join(home, 'checkout')
  mkdirSync(join(checkout, '.git'), { recursive: true })
  mkdirSync(join(root, 'versions'), { recursive: true })
  spawnSync('ln', ['-s', checkout, join(root, 'versions', 'dev')])
  spawnSync('ln', ['-s', join('versions', 'dev'), join(root, 'current')])
  let r = dominus(env, 'update')
  assert.equal(r.status, 1)
  assert.match(r.stderr, /dev mode\): git pull there instead/)

  r = dominus(env, 'use', 'release')
  assert.equal(r.status, 1)
  assert.match(r.stderr, /no release is installed: download \S+\.tar\.gz from https:\/\/\S+\/releases and run dominus install <file>/)
  assert.doesNotMatch(r.stderr, /dominus update/, 'update refuses in dev mode')

  rmSync(join(root, 'current'))
  r = dominus(env, 'use', 'release')
  assert.match(r.stderr, /no release is installed: run dominus update/)
  r = dominus(env, 'install', release('2.1.0'))
  assert.equal(r.status, 0, r.stderr)
  r = dominus(env, 'update')
  assert.equal(r.status, 1)
  assert.match(r.stderr, /couldn’t check for an update/)
})

function staleCheckout() {
  const { root, env, home } = world()
  const checkout = join(home, 'checkout')
  const desktop = join(checkout, 'desktop')
  mkdirSync(join(checkout, '.git'), { recursive: true })
  mkdirSync(join(desktop, 'node_modules', 'electron'), { recursive: true })
  for (const f of ['package.json', 'package-lock.json', 'node_modules/.package-lock.json']) writeFileSync(join(desktop, f), '{}')
  utimesSync(join(desktop, 'node_modules', '.package-lock.json'), 1000, 1000)
  writeFileSync(join(desktop, 'build.mjs'), "import { existsSync } from 'node:fs'\nconsole.log('built with', existsSync('node_modules/new') ? 'new' : 'old')\n")
  mkdirSync(join(root, 'versions'), { recursive: true })
  symlinkSync(checkout, join(root, 'versions', 'dev'))
  symlinkSync(join('versions', 'dev'), join(root, 'current'))
  const bin = join(home, 'bin')
  mkdirSync(bin)
  writeFileSync(join(bin, 'npm'), '#!/bin/sh\nmkdir -p node_modules/electron\ntouch node_modules/new node_modules/electron/install.js node_modules/.package-lock.json\n')
  chmodSync(join(bin, 'npm'), 0o755)
  return { desktop, home, env: { ...env, PATH: `${bin}:${env.PATH}` } }
}

test('restart in dev mode installs packages whose lockfile changed, once, and restart --daemon leaves them', () => {
  const { desktop, env } = staleCheckout()
  assert.equal(dominus(env, 'restart', '--daemon').status, 0)
  assert.ok(!existsSync(join(desktop, 'node_modules', 'new')))

  const first = dominus(env, 'restart')
  assert.equal(first.status, 0, first.stderr)
  assert.match(first.stdout, /installing the npm packages of desktop\/: its lockfile changed[\s\S]*built with new/)
  assert.doesNotMatch(dominus(env, 'restart').stdout, /installing/)
})

test('restart --daemon installs only the packages the backend needs, because the open app runs from desktop’s', () => {
  const { desktop, env } = staleCheckout()
  const checkout = dirname(desktop)
  writeFileSync(join(checkout, 'package.json'), JSON.stringify({ dependencies: { zod: '4.6.7' } }))
  writeFileSync(join(checkout, 'package-lock.json'), '{}')
  const r = dominus(env, 'restart', '--daemon')
  assert.equal(r.status, 0, r.stderr)
  assert.ok(existsSync(join(checkout, 'node_modules', 'new')))
  assert.ok(!existsSync(join(desktop, 'node_modules', 'new')), 'desktop/node_modules was switched under the open app')
  assert.match(dominus(env, 'restart').stdout, /installing the npm packages of desktop\//)
})

test('the app runs until the new packages are ready, and they are switched only once it stopped', async () => {
  const { desktop, home, env } = staleCheckout()
  const seen = join(home, 'seen.json')
  const app = `const fs = require('node:fs')
process.on('SIGTERM', () => {
  const stage = fs.readdirSync('.').find(n => n.startsWith('.packages-'))
  fs.writeFileSync(${JSON.stringify(seen)}, JSON.stringify({ isReady: !!stage && fs.existsSync(stage + '/node_modules/new'), isSwitched: fs.existsSync('node_modules/new') }))
  process.exit()
})
setInterval(() => {}, 1000)
console.log('up')`
  const child = spawn(process.execPath, ['-e', app, 'electron-stand-in'], { cwd: desktop, stdio: ['ignore', 'pipe', 'ignore'] })
  await once(child.stdout, 'data')
  writeFileSync(pidFileOf(env, 'desktopPid'), String(child.pid))
  const cli = spawn(process.execPath, [CLI, 'restart'], { env, stdio: 'ignore' })
  await once(cli, 'close')
  assert.deepEqual(JSON.parse(readFileSync(seen, 'utf8')), { isReady: true, isSwitched: false })
  assert.ok(existsSync(join(desktop, 'node_modules', 'new')))
})

test('a tarball without VERSION is refused and leaves nothing behind', () => {
  const { root, env } = world()
  const empty = join(box, 'empty')
  mkdirSync(join(empty, 'dominus-x'), { recursive: true })
  const tarball = join(box, 'empty.tar.gz')
  spawnSync('tar', ['-czf', tarball, '-C', empty, 'dominus-x'])
  const r = dominus(env, 'install', tarball)
  assert.equal(r.status, 1)
  assert.match(r.stderr, /has no VERSION: not a Dominus release/)
  assert.deepEqual(spawnSync('ls', ['-A', join(root, 'versions')], { encoding: 'utf8' }).stdout, '')
})

test('a restart run in the app’s own terminal outlives it, and the app opens again', async () => {
  const { desktop, home, env } = staleCheckout()
  const reopened = join(home, 'reopened')
  const electron = join(desktop, 'node_modules', 'electron', 'dist', 'electron')
  mkdirSync(dirname(electron), { recursive: true })
  writeFileSync(electron, `#!/bin/sh\necho "dev=$DOMINUS_DEV" > "${reopened}"\n`)
  chmodSync(electron, 0o755)
  const later = new Date(Date.now() + 1000)
  utimesSync(join(desktop, 'node_modules', '.package-lock.json'), later, later)
  const cliPid = join(home, 'cli.pid')
  const app = `process.on('SIGTERM', () => {
  process.kill(Number(require('node:fs').readFileSync(${JSON.stringify(cliPid)}, 'utf8')), 'SIGHUP')
  console.log('closed')
  setTimeout(() => process.exit(), 300)
})
setInterval(() => {}, 1000)
console.log('up')`
  const child = spawn(process.execPath, ['-e', app, 'electron-stand-in'], { stdio: ['ignore', 'pipe', 'ignore'] })
  await once(child.stdout, 'data')
  writeFileSync(pidFileOf(env, 'desktopPid'), String(child.pid))
  const cli = spawn(process.execPath, [CLI, 'restart'], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  writeFileSync(cliPid, String(cli.pid))
  child.stdout.once('data', () => {
    cli.stdout.destroy()
    cli.stderr.destroy()
  })
  cli.stdout.resume()
  assert.deepEqual(await once(cli, 'close'), [0, null])
  assert.equal(await written(reopened), 'dev=1\n')
})

test('the app is told when it opens as it was built before, and only then', async () => {
  const { desktop, home, env } = staleCheckout()
  const opened = join(home, 'opened')
  const electron = join(desktop, 'node_modules', 'electron', 'dist', 'electron')
  mkdirSync(dirname(electron), { recursive: true })
  writeFileSync(electron, `#!/bin/sh\necho "old=$DOMINUS_OLD_BUILD" > "${opened}"\n`)
  chmodSync(electron, 0o755)
  const later = new Date(Date.now() + 1000)
  utimesSync(join(desktop, 'node_modules', '.package-lock.json'), later, later)
  assert.equal(dominus({ ...env, DOMINUS_OLD_BUILD: '1' }, 'restart').status, 0)
  assert.equal(await written(opened), 'old=\n')
  rmSync(opened)
  writeFileSync(join(desktop, 'build.mjs'), 'process.exit(1)\n')
  assert.equal(dominus(env, 'restart').status, 0)
  assert.equal(await written(opened), 'old=1\n')
})

test('a restart that closed the app and can’t open it again fails, and the log says why', async () => {
  const { env, home } = world()
  assert.equal(dominus(env, 'install', release('2.1.0')).status, 0)
  assert.equal(dominus(env, 'restart').status, 0, 'no app was open, so none is missed')
  const child = spawn(process.execPath, ['-e', "setInterval(() => {}, 1000); console.log('up')", 'electron-stand-in'], { stdio: ['ignore', 'pipe', 'ignore'] })
  await once(child.stdout, 'data')
  writeFileSync(pidFileOf(env, 'desktopPid'), String(child.pid))
  const cli = spawn(process.execPath, [CLI, 'restart'], { env, stdio: 'ignore' })
  assert.deepEqual(await once(cli, 'close'), [1, null])
  assert.match(readFileSync(join(home, 'logs', 'dominus.log'), 'utf8'), /ERROR dominus: app not started \{"err":"the desktop app isn’t installed/)
})

test('a release opened from a shell of the dev app is not in dev mode', async () => {
  const { home, root, env } = world()
  assert.equal(dominus(env, 'install', release('2.1.0')).status, 0)
  const opened = join(home, 'opened')
  const electron = join(root, 'versions', '2.1.0', 'desktop', 'electron', 'electron')
  mkdirSync(dirname(electron), { recursive: true })
  writeFileSync(electron, `#!/bin/sh\necho "dev=$DOMINUS_DEV" > "${opened}"\n`)
  chmodSync(electron, 0o755)
  assert.equal(dominus({ ...env, DOMINUS_DEV: '1' }).status, 0)
  assert.equal(await written(opened), 'dev=\n')
})

test('without Claude Code, switching versions says nothing about its plugins', () => {
  const { home, env } = world()
  const r = dominus({ ...env, AGENT_HUB_CLAUDE: join(home, 'no-claude') }, 'install', release('2.1.0'))
  assert.equal(r.status, 0, r.stderr)
  assert.doesNotMatch(r.stdout, /couldn’t run claude/)
})

test('a second update is refused while one runs, and goes ahead once that one has crashed', async () => {
  const { home, root, env } = world()
  assert.equal(dominus(env, 'install', release('2.1.0')).status, 0)
  const net = join(home, 'slow.mjs')
  const latest = { version: '2.2.0', url: 'https://releases.test/x.tar.gz', sha256: 'f'.repeat(64) }
  writeFileSync(net, `globalThis.fetch = async url => {
  if (String(url).endsWith('/latest.json')) return Response.json(${JSON.stringify(latest)})
  setInterval(() => {}, 1000)
  return new Promise(() => {})
}
`)
  const first = spawn(process.execPath, ['--import', net, CLI, 'update'], { env, stdio: ['ignore', 'pipe', 'ignore'] })
  await once(first.stdout, 'data')
  const second = dominus(env, 'install', release('2.3.0'))
  assert.equal(second.status, 1)
  assert.match(second.stderr, /another command is already updating Dominus/)
  assert.equal(readlinkSync(join(root, 'current')), join('versions', '2.1.0'))
  first.kill('SIGKILL')
  await once(first, 'exit')
  assert.equal(dominus(env, 'install', release('2.3.0')).status, 0)
  assert.equal(readlinkSync(join(root, 'current')), join('versions', '2.3.0'))
  assert.ok(!existsSync(join(root, 'update.pid')))
})

test('a tarball whose VERSION is no version installs nothing and moves nothing', () => {
  const root = mkdtempSync(join(tmpdir(), 'release-version-'))
  after(() => rmSync(root, { recursive: true, force: true }))
  const at = join(root, 'one', 'home')
  for (const version of ['../../evil', '..', 'v1.2.3', 'dev', 'a\0b']) {
    const src = join(root, 'src', 'd')
    mkdirSync(src, { recursive: true })
    writeFileSync(join(src, 'VERSION'), version)
    const tarball = join(root, 'd.tar.gz')
    spawnSync('tar', ['-czf', tarball, '-C', join(root, 'src'), 'd'])
    assert.throws(() => unpack(tarball, at), /not a Dominus release/, version)
    assert.deepEqual(readdirSync(join(at, 'versions')), [], version)
  }
  assert.deepEqual(readdirSync(root).sort(), ['d.tar.gz', 'one', 'src'])
})

function updating(version: string, change: { sha256?: string; status?: number } = {}) {
  const { home, root, env } = world()
  assert.equal(dominus(env, 'install', release('2.1.0')).status, 0)
  const tarball = release(version)
  const sha256 = change.sha256 ?? createHash('sha256').update(readFileSync(tarball)).digest('hex')
  const net = join(home, 'net.mjs')
  writeFileSync(net, `import { readFileSync } from 'node:fs'
globalThis.fetch = async url => String(url).endsWith('/latest.json') ? Response.json(${JSON.stringify({ version, url: 'https://releases.test/x.tar.gz', sha256 })}) : new Response(readFileSync(${JSON.stringify(tarball)}), { status: ${change.status ?? 200} })
`)
  const r = spawnSync(process.execPath, ['--import', net, CLI, 'update'], { env, encoding: 'utf8', timeout: 30_000 })
  return { r, current: readlinkSync(join(root, 'current')), versions: readdirSync(join(root, 'versions')).sort() }
}

test('update installs the newest release and leaves no download behind', () => {
  const { r, current, versions } = updating('2.2.0')
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /Updating Dominus 2\.1\.0 -> 2\.2\.0/)
  assert.deepEqual([current, versions], [join('versions', '2.2.0'), ['2.1.0', '2.2.0']])
})

test('an update whose sha256 is wrong, or that cannot be downloaded, changes nothing', () => {
  for (const [change, why] of [[{ sha256: 'f'.repeat(64) }, /sha256 is [0-9a-f]{64}, not f{64}: nothing was changed/], [{ status: 404 }, /answered 404/]] as const) {
    const { r, current, versions } = updating('2.2.0', change)
    assert.equal(r.status, 1)
    assert.match(r.stderr, why)
    assert.deepEqual([current, versions], [join('versions', '2.1.0'), ['2.1.0']])
  }
})

test('update with nothing newer downloads nothing', () => {
  const { r, versions } = updating('2.0.0', { status: 500 })
  assert.deepEqual([r.status, versions], [0, ['2.1.0']])
  assert.match(r.stdout, /Dominus 2\.1\.0 is the newest release/)
})

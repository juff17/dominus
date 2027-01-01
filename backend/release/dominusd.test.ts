import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type TestContext, after, test } from 'node:test'
import { stopFrom } from './dominusd.ts'

const CLI = join(import.meta.dirname, 'cli.ts')
const box = mkdtempSync(join(tmpdir(), 'release-dominusd-'))
after(() => rmSync(box, { recursive: true, force: true }))

test('stopFrom stops only the process its pid file names, and kills one that ignores SIGTERM', async () => {
  const pidFile = join(box, 'stubborn.pid')
  assert.equal(await stopFrom(pidFile, () => true, 'none'), 'none', 'no pid file')
  const child = spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000); console.log('up')", 'stubborn-marker'], { stdio: ['ignore', 'pipe', 'ignore'] })
  await once(child.stdout, 'data')
  writeFileSync(pidFile, String(child.pid))
  assert.equal(await stopFrom(pidFile, c => c.includes('not-this-one'), 'other'), 'none', 'another process: left alone')
  assert.equal(await stopFrom(pidFile, c => c.includes('stubborn-marker'), 'stubborn', 500), 'killed')
  await new Promise(r => child.once('exit', r))
})

test('stopFrom waits longer for one that is finishing something, says so once, and still ends one that hangs', async () => {
  const pidFile = join(box, 'busy.pid')
  const start = async (onStop: string) => {
    const child = spawn(process.execPath, ['-e', `process.on('SIGTERM', () => { ${onStop} }); setInterval(() => {}, 1000); console.log('up')`], { stdio: ['ignore', 'pipe', 'ignore'] })
    await once(child.stdout, 'data')
    writeFileSync(pidFile, String(child.pid))
    return child
  }
  let said = 0
  const busy = (waitMs: number, isBusy = true) => ({ is: () => isBusy, waitMs, say: () => void said++ })
  await start('setTimeout(() => process.exit(), 800)')
  assert.equal(await stopFrom(pidFile, () => true, 'sending', 200, busy(20_000)), 'stopped')
  assert.equal(said, 1)
  await start('')
  assert.equal(await stopFrom(pidFile, () => true, 'hung', 200, busy(600)), 'killed')
  await start('')
  assert.equal(await stopFrom(pidFile, () => true, 'idle', 200, busy(20_000, false)), 'killed', 'nothing under way, so no longer wait')
  assert.equal(said, 2)
})

test('stopFrom kills one that took the request and then hangs, once its longer wait is over, and says so once', async () => {
  const pidFile = join(box, 'hung.pid')
  const child = spawn(process.execPath, ['-e', "process.on('SIGTERM', () => process.exit(7)); setInterval(() => {}, 1000); console.log('up')"], { stdio: ['ignore', 'pipe', 'ignore'] })
  await once(child.stdout, 'data')
  writeFileSync(pidFile, String(child.pid))
  const ended = once(child, 'exit')
  let said = 0
  assert.equal(await stopFrom(pidFile, () => true, 'hung', 100, { ask: async () => true, is: () => false, waitMs: 500, say: () => void said++ }), 'killed')
  assert.deepEqual([await ended, said], [[null, 'SIGKILL'], 1])
})

test('stopFrom sends no signal to one that took the request to finish, and gives it the longer wait', async () => {
  const pidFile = join(box, 'asked.pid')
  const child = spawn(process.execPath, ['-e', "process.on('SIGTERM', () => process.exit(7)); process.on('message', () => setTimeout(() => process.exit(3), 600)); setInterval(() => {}, 1000); console.log('up')"], { stdio: ['ignore', 'pipe', 'ignore', 'ipc'] })
  await once(child.stdout ?? assert.fail('no output'), 'data')
  writeFileSync(pidFile, String(child.pid))
  const ended = once(child, 'exit')
  const ask = async () => child.send('finish')
  assert.equal(await stopFrom(pidFile, () => true, 'asked', 200, { ask, is: () => false, waitMs: 20_000, say: () => {} }), 'stopped')
  assert.deepEqual(await ended, [3, null])
})

const DOMINUSD = `import { spawn } from 'node:child_process'
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
const [version, run] = [readFileSync(import.meta.dirname + '/../../VERSION', 'utf8').trim(), process.env.XDG_RUNTIME_DIR + '/agent-hub']
appendFileSync(run + '/ran', version + ' ' + process.pid + ' ' + (existsSync(import.meta.dirname + '/../../node_modules/new') ? 'new' : 'old') + '\\n')
writeFileSync(run + '/dominusd.pid', String(process.pid))
rmSync(run + '/api.sock', { force: true })
const refuses = run + '/refuses'
const refused = existsSync(refuses) ? readFileSync(refuses, 'utf8') : ''
if (refused === 'once') rmSync(refuses)
const server = createServer((req, res) => {
  res.setHeader('content-type', 'application/json')
  if (req.method === 'GET') return res.end(JSON.stringify({ build: version, pid: process.pid, refused }))
  res.statusCode = 404
  res.end()
})
server.listen(run + '/api.sock')
const client = run + '/client'
const starts = () => readFileSync(run + '/ran', 'utf8').split('\\n').length
process.on('SIGTERM', () => server.close(() => {
  if (!existsSync(client)) return process.exit()
  rmSync(client)
  const before = starts()
  spawn(import.meta.dirname + '/../bin/dominusd', [], { detached: true, stdio: 'ignore' }).unref()
  setInterval(() => starts() > before && process.exit(), 10)
}))
`
const LAUNCHER = `#!/bin/sh\nexec '${process.execPath}' "$(dirname "$0")/../daemon/dominusd.ts"\n`

function installed(t: TestContext) {
  const home = mkdtempSync(join(box, 'home-'))
  const root = join(home, 'install')
  const run = join(home, 'run', 'agent-hub')
  const env = { PATH: process.env.PATH ?? '', HOME: home, DOMINUS_HOME: root, XDG_RUNTIME_DIR: join(home, 'run'), XDG_STATE_HOME: join(home, 'state'), AGENT_HUB_LOG_DIR: join(home, 'logs') }
  mkdirSync(run, { recursive: true })
  const add = (version: string, launcher = LAUNCHER) => {
    const backend = join(root, 'versions', version, 'backend')
    for (const dir of ['bin', 'daemon']) mkdirSync(join(backend, dir), { recursive: true })
    writeFileSync(join(root, 'versions', version, 'VERSION'), version)
    writeFileSync(join(backend, 'daemon', 'dominusd.ts'), DOMINUSD)
    const path = join(backend, 'bin', 'dominusd')
    writeFileSync(path, launcher)
    chmodSync(path, 0o755)
    return path
  }
  const ran = () => (existsSync(join(run, 'ran')) ? readFileSync(join(run, 'ran'), 'utf8').trim().split('\n') : []).map(l => ({ version: l.split(' ')[0], pid: Number(l.split(' ')[1]), packages: l.split(' ')[2] }))
  const alive = () => ran().filter(({ pid }) => existsSync(`/proc/${pid}`))
  t.after(() => {
    for (const { pid } of alive()) process.kill(pid, 'SIGKILL')
  })
  const running = async (path: string) => {
    const child = spawn(path, [], { env, stdio: 'ignore' })
    for (const end = Date.now() + 10_000; !existsSync(join(run, 'api.sock')); ) {
      assert.ok(Date.now() < end, 'it never listened')
      await new Promise(r => setTimeout(r, 20))
    }
    return child
  }
  const cli = async (...args: string[]) => {
    const child = spawn(process.execPath, [CLI, ...args], { env, stdio: ['ignore', 'pipe', 'ignore'] })
    let out = ''
    child.stdout.on('data', d => (out += d))
    const [exit] = await once(child, 'close')
    return { exit, out }
  }
  return { root, run, env, add, ran, alive, running, cli, use: (version: string) => symlinkSync(join('versions', version), join(root, 'current')) }
}

test('restart --daemon starts dominusd again when it was running, and leaves it off when it was not', async t => {
  const w = installed(t)
  const path = w.add('2.1.0')
  w.use('2.1.0')
  assert.deepEqual(await w.cli('restart', '--daemon'), { exit: 0, out: '  dominusd: not running\n' })
  assert.deepEqual(w.ran(), [])
  const old = await w.running(path)
  const gone = once(old, 'exit')
  assert.deepEqual(await w.cli('restart', '--daemon'), { exit: 0, out: '  dominusd: stopped\n  dominusd: started\n' })
  await gone
  assert.deepEqual([w.ran().length, w.alive().length], [2, 1])
})

test('restart --daemon never leaves a dominusd that a client started on the packages before', async t => {
  const w = installed(t)
  const path = w.add('2.1.0')
  w.use('2.1.0')
  const checkout = join(w.root, 'versions', '2.1.0')
  mkdirSync(join(checkout, '.git'))
  writeFileSync(join(checkout, 'package.json'), JSON.stringify({ dependencies: { zod: '4.6.7' } }))
  writeFileSync(join(checkout, 'package-lock.json'), '{}')
  const bin = join(w.run, 'bin')
  mkdirSync(bin)
  writeFileSync(join(bin, 'npm'), '#!/bin/sh\nmkdir node_modules\ntouch node_modules/new node_modules/.package-lock.json\n')
  chmodSync(join(bin, 'npm'), 0o755)
  w.env.PATH = `${bin}:${w.env.PATH}`
  await w.running(path)
  writeFileSync(join(w.run, 'client'), '')
  const { exit, out } = await w.cli('restart', '--daemon')
  assert.equal(exit, 0, out)
  assert.deepEqual(w.ran().map(x => x.packages), ['old', 'old', 'new'])
  assert.deepEqual(w.alive().map(x => x.packages), ['new'])
})

test('when an older version gets in first, it is stopped and the one in use started', async t => {
  const w = installed(t)
  const older = w.add('2.0.0')
  const path = w.add('2.1.0', `#!/bin/sh\nif [ ! -e '${w.run}/beaten' ]; then : >'${w.run}/beaten'; exec '${older}'; fi\n${LAUNCHER.split('\n')[1]}\n`)
  w.use('2.1.0')
  writeFileSync(join(w.run, 'beaten'), '')
  await w.running(path)
  rmSync(join(w.run, 'beaten'))
  const { exit, out } = await w.cli('restart', '--daemon')
  assert.deepEqual([exit, out], [0, '  dominusd: stopped\n  dominusd: started\n'])
  assert.deepEqual(w.ran().map(x => x.version), ['2.1.0', '2.0.0', '2.1.0'])
  assert.deepEqual(w.alive().map(x => x.version), ['2.1.0'])
})

test('when another version keeps getting in, the command says which one runs, and fails', { timeout: 40_000 }, async t => {
  const w = installed(t)
  const older = w.add('2.0.0')
  const path = w.add('2.1.0', `#!/bin/sh\nexec '${older}'\n`)
  w.use('2.1.0')
  await w.running(path)
  writeFileSync(join(w.run, 'refuses'), 'once')
  const { exit, out } = await w.cli('restart', '--daemon')
  assert.equal(exit, 1)
  assert.match(out, /dominusd: Dominus 2\.0\.0 runs instead of 2\.1\.0\. Something starts it again/)
  assert.doesNotMatch(out, /can’t open your data/, 'an earlier try refused, the last one did not')
})

test('one that refused once and then doesn’t start is said not to start', { timeout: 40_000 }, async t => {
  const w = installed(t)
  const path = w.add('2.1.0')
  w.use('2.1.0')
  await w.running(path)
  writeFileSync(join(w.run, 'refuses'), 'once')
  writeFileSync(path, `#!/bin/sh\nif [ ! -e '${w.run}/refuses' ]; then exit 1; fi\n${LAUNCHER.split('\n')[1]}\n`)
  const { exit, out } = await w.cli('restart', '--daemon')
  assert.deepEqual([exit, w.ran().length], [1, 2])
  assert.match(out, /dominusd: it didn’t start\. Look in/)
})

test('one that can’t open the data is started again, and said with its reason when that doesn’t help', async t => {
  const w = installed(t)
  const path = w.add('2.1.0')
  w.use('2.1.0')
  await w.running(path)
  writeFileSync(join(w.run, 'refuses'), 'once')
  assert.deepEqual(await w.cli('restart', '--daemon'), { exit: 0, out: '  dominusd: stopped\n  dominusd: started\n' })
  assert.equal(w.ran().length, 3)
  writeFileSync(join(w.run, 'refuses'), 'The disk is full.')
  assert.deepEqual(await w.cli('restart', '--daemon'), { exit: 1, out: '  dominusd: stopped\n  dominusd: it runs, but can’t open your data yet: The disk is full.\n' })
  assert.equal(w.alive().length, 1)
})

test('a dominusd that doesn’t start is said, with where to look, and the command fails', { timeout: 40_000 }, async t => {
  const w = installed(t)
  const path = w.add('2.1.0')
  w.use('2.1.0')
  await w.running(path)
  writeFileSync(path, '#!/bin/sh\nexit 1\n')
  const { exit, out } = await w.cli('restart', '--daemon')
  assert.equal(exit, 1)
  assert.match(out, /dominusd: it didn’t start\. Look in .*logs to see why, then run dominus restart/)
  await w.cli('restart', '--daemon')
  rmSync(path)
  await w.running(w.add('2.1.0'))
  rmSync(path)
  assert.match((await w.cli('restart', '--daemon')).out, /dominusd: not started \(.*dominusd is missing\)/)
  assert.deepEqual(w.alive(), [])
})

import assert from 'node:assert/strict'
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { request } from 'node:http'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { CONF, REPO } from '../../tests/harness.mjs'
import { asAgentOf } from '../../tests/e2e/ask.mjs'
import { launch, until } from './harness.mjs'

const VERSION = readFileSync(join(REPO, 'VERSION'), 'utf8').trim()
const OLDER = '0.0.1'

function running(w) {
  const here = `XDG_RUNTIME_DIR=${w.env.XDG_RUNTIME_DIR}\0`
  const isOurs = pid => {
    try {
      return readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes('daemon/dominusd.ts') && readFileSync(`/proc/${pid}/environ`, 'utf8').includes(here)
    } catch {
      return false
    }
  }
  return readdirSync('/proc').filter(pid => /^\d+$/.test(pid) && isOurs(pid)).map(Number)
}

function install(root) {
  const add = version => {
    const dir = join(root, 'versions', version)
    mkdirSync(dir, { recursive: true })
    cpSync(join(REPO, 'backend'), join(dir, 'backend'), { recursive: true })
    for (const part of ['node_modules', 'theme', 'plugins', 'package.json']) symlinkSync(join(REPO, part), join(dir, part))
    writeFileSync(join(dir, 'VERSION'), `${version}\n`)
    return dir
  }
  return { dir: add(VERSION), add, use: version => symlinkSync(join('versions', version), join(root, 'current')) }
}

async function openApp(t, { isCheckout = false, begin = async () => {}, env = {} } = {}) {
  let made
  const app = await launch({
    env,
    prepare: w => {
      const root = join(w.root, 'install')
      made = { root, ...install(root) }
      made.use(VERSION)
      if (isCheckout) {
        mkdirSync(join(made.dir, '.git', 'refs', 'heads'), { recursive: true })
        writeFileSync(join(made.dir, '.git', 'HEAD'), 'ref: refs/heads/main\n')
      }
      Object.assign(w.env, { DOMINUS_HOME: root })
      Object.assign(env, { DOMINUS_REPO: join(root, 'current') })
    },
    begin: w => begin({ w, ...made }),
  })
  const proc = app.app.process()
  const quit = async () => {
    if (proc.exitCode !== null || proc.signalCode !== null) return
    void app.app.close().catch(err => console.error('the app closed badly', err))
    await until('the app to quit', () => proc.exitCode !== null || proc.signalCode !== null)
  }
  t.after(async () => {
    const { w } = app
    await quit()
    for (const pid of running(w)) process.kill(pid, 'SIGKILL')
    await app.close()
  })
  return { ...app, ...made, quit, health: async () => (await app.d.get('/v1/health').catch(() => ({ body: {} }))).body }
}

const startFrom = async (w, dir, ...args) => {
  const child = spawn(process.execPath, [join(dir, 'backend', 'daemon', 'dominusd.ts'), ...args], { env: w.env, stdio: 'ignore' })
  await until('it to list the agents', () => existsSync(w.sock) && readFileSync(join(w.env.XDG_RUNTIME_DIR, 'agent-hub', 'dominusd.pid'), 'utf8') === String(child.pid))
  return child
}
const stopRunning = async w => {
  for (const pid of running(w)) process.kill(pid, 'SIGTERM')
  await until('dominusd to leave', () => running(w).length === 0)
}
const logOf = (w, name) => readFileSync(join(w.env.XDG_STATE_HOME, 'agent-hub', 'logs', `${name}.log`), 'utf8')
const checkedSame = t => until('the versions found to be the same', () => /versions checked .*"step":"same"/.test(logOf(t.w, 'desktop')))
const commit = (dir, id) => writeFileSync(join(dir, '.git', 'refs', 'heads', 'main'), `${id.repeat(40)}\n`)
const focus = t => t.app.evaluate(({ app }) => void app.emit('browser-window-focus'))

test('an app that meets an older backend replaces it by itself, once it finished, and says nothing', async t => {
  const a = await openApp(t, {
    begin: async ({ w, add }) => {
      await stopRunning(w)
      await startFrom(w, add(OLDER), '--stay')
    },
  })
  await until('this version to answer', async () => (await a.health()).build === VERSION, 30_000)
  await until('one to be left', () => running(a.w).length === 1)
  await a.page.getByTestId('connection').filter({ hasText: 'live' }).waitFor()
  await checkedSame(a)
  await a.painted()
  assert.equal(await a.page.getByTestId('skew').count(), 0)
  assert.match(logOf(a.w, 'dominusd'), /finishing .*"by":"app"/)

  mkdirSync(join(a.root, 'versions', '99.0.0'))
  writeFileSync(join(a.root, 'versions', '99.0.0', 'VERSION'), '99.0.0')
  rmSync(join(a.root, 'current'))
  a.use('99.0.0')
  await focus(a)
  await a.page.getByTestId('skew').filter({ hasText: `Dominus 99.0.0 is installed, and this window still runs ${VERSION}.` }).waitFor()
})

test('when that doesn’t help, a banner asks, and says so when a restart fails', async t => {
  const a = await openApp(t, {
    begin: async ({ w, dir, add }) => {
      writeFileSync(join(dir, 'backend', 'bin', 'dominus'), '#!/bin/sh\nexit 1\n')
      await stopRunning(w)
      await startFrom(w, add(OLDER), '--stay')
    },
  })
  const banner = a.page.getByTestId('skew')
  await banner.filter({ hasText: `This window runs Dominus ${VERSION}, but dominusd runs ${OLDER}.` }).waitFor()
  await banner.getByRole('button', { name: 'Restart Dominus' }).click()
  await a.toast().filter({ hasText: 'Couldn’t restart Dominus. Run dominus restart in a terminal to see why.' }).waitFor()
  await banner.getByRole('button', { name: 'Restart Dominus' }).waitFor()
})

test('in a checkout, code that moved restarts nothing until the one button is clicked', async t => {
  const asked = join(process.env.TMPDIR ?? '/tmp', `asked-${process.pid}`)
  t.after(() => rmSync(asked, { force: true }))
  const a = await openApp(t, {
    isCheckout: true,
    begin: async ({ w, dir }) => {
      writeFileSync(join(dir, 'backend', 'bin', 'dominus'), `#!/bin/sh\necho "$@" >>'${asked}'\n`)
      commit(dir, 'a')
      await stopRunning(w)
      await startFrom(w, dir, '--stay')
    },
  })
  const before = running(a.w)
  await focus(a)
  await checkedSame(a)
  await a.painted()
  const banner = a.page.getByTestId('skew')
  assert.equal(await banner.count(), 0)
  commit(a.dir, 'b')
  await focus(a)
  await banner.filter({ hasText: 'The code has changed since Dominus started. Restart Dominus to run it.' }).waitFor()
  assert.deepEqual([running(a.w), existsSync(asked)], [before, false])
  await banner.getByRole('button', { name: 'Restart Dominus' }).click()
  await until('the restart', () => existsSync(asked))
  assert.equal(readFileSync(asked, 'utf8'), 'restart\n')
  commit(a.dir, 'a')
  await focus(a)
  await banner.waitFor({ state: 'detached' })
})

test('while the backend finishes its work, on a replace or a restart from the app, a quiet notice says so', async t => {
  const marks = {}
  const slow = (dir, path) => writeFileSync(join(dir, 'backend', 'bin', 'dominus'), `#!/bin/sh\nwhile [ ! -f '${path}' ]; do sleep 0.05; done\nrm '${path}'\nexit 1\n`)
  const a = await openApp(t, {
    begin: async ({ w, dir, add }) => {
      marks.go = join(w.root, 'go-on')
      slow(dir, marks.go)
      await stopRunning(w)
      await startFrom(w, add(OLDER), '--stay')
    },
  })
  const banner = a.page.getByTestId('skew')
  const finishing = banner.filter({ hasText: 'Dominus is finishing its work before it restarts.' })
  await finishing.waitFor()
  assert.deepEqual([await banner.getAttribute('data-tone'), await banner.getByRole('button').count()], ['quiet', 0])
  writeFileSync(marks.go, '')
  await banner.filter({ hasText: `but dominusd runs ${OLDER}` }).waitFor()
  await banner.getByRole('button', { name: 'Restart Dominus' }).click()
  await finishing.waitFor()
  writeFileSync(marks.go, '')
  await a.toast().filter({ hasText: 'Couldn’t restart Dominus.' }).waitFor()
  await banner.filter({ hasText: `but dominusd runs ${OLDER}` }).waitFor()
})

test('an app that couldn’t be built from the new code says so', async t => {
  const a = await openApp(t, { env: { DOMINUS_OLD_BUILD: '1' } })
  await a.page.getByTestId('skew').filter({ hasText: 'The app couldn’t be built from the new code, so this window runs the old one.' }).waitFor()
})

test('closing the app leaves the backend and the agents’ tools running, and an agent starts it when it is gone', async t => {
  const a = await openApp(t)
  await stopRunning(a.w)
  await until('the app to start it', () => running(a.w).length === 1, 30_000)
  const [pid] = running(a.w)
  const { body } = await until('a session’s token', async () => {
    const r = await a.d.call('POST', '/v1/mcp/sessions', {}, asAgentOf(a.w)).catch(() => ({ status: 0 }))
    return r.status === 201 && r
  })
  await a.quit()
  const said = await new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port: body.port, path: '/mcp', method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${body.token}` } }, res => {
      let text = ''
      res.on('data', c => (text += c)).on('end', () => resolve(text))
    })
    req.on('error', reject)
    req.end(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'add_note', arguments: { title: 'With the app closed', message: 'x' } } }))
  })
  assert.match(said, /"isError":false/)
  assert.deepEqual(running(a.w), [pid])
  await stopRunning(a.w)
  const todo = spawn(join(CONF, 'bin', 'dominus-todo'), ['list', '--json'], { env: a.w.env, stdio: 'ignore' })
  assert.deepEqual(await once(todo, 'exit'), [0, null])
  assert.equal(running(a.w).length, 1)
})

test('data the backend can’t open, and one that doesn’t start, are said in a banner', async t => {
  const a = await openApp(t)
  const [program, database] = [join(a.dir, 'backend', 'bin', 'dominusd'), join(a.w.env.XDG_STATE_HOME, 'dominus', 'dominus.db')]
  renameSync(program, `${program}.gone`)
  await stopRunning(a.w)
  const banner = a.page.getByTestId('skew')
  await banner.filter({ hasText: 'dominusd doesn’t start or doesn’t answer.' }).waitFor({ timeout: 60_000 })
  const db = new DatabaseSync(database)
  db.exec('PRAGMA journal_mode = DELETE; PRAGMA user_version = 99')
  db.close()
  renameSync(`${program}.gone`, program)
  await startFrom(a.w, a.dir)
  await banner.filter({ hasText: 'Your data was saved by a newer version of Dominus. Update Dominus' }).waitFor({ timeout: 60_000 })
  assert.equal(await banner.getByRole('button').count(), 0)
})

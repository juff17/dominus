import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { launch, onDesktop, until } from './harness.mjs'

const hasGi = () => process.env.CI === 'true' || spawnSync('python3', ['-c', 'import gi']).status === 0
const skip = (!onDesktop && 'needs a desktop of its own: npm run test:windows') || (!hasGi() && 'python3-gi is not installed')
const gdbus = (dest, path, method, ...args) => execFileSync('gdbus', ['call', '--session', '--dest', dest, '--object-path', path, '--method', method, ...args], { encoding: 'utf8' })

let said = ''
let host
async function startHost() {
  said = ''
  host = spawn('python3', [join(import.meta.dirname, 'trayhost.py')], { stdio: ['ignore', 'pipe', 'inherit'] })
  host.stdout.on('data', b => (said += b))
  await until('the test tray', () => {
    assert.equal(host.exitCode, null, 'the test tray needs python3-gi')
    return said.includes('ready')
  })
}
async function stopHost() {
  if (!host || host.exitCode !== null || host.signalCode) return
  const gone = once(host, 'exit')
  host.kill()
  await gone
}
after(stopHost)

const item = () => until('the tray icon', () => said.match(/^(\S+?)(\/\S+)$/m))
async function click() {
  const [, dest, path] = await item()
  gdbus(dest, path, 'org.kde.StatusNotifierItem.Activate', '0', '0')
}
const open = isOn => launch({ env: { DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS }, prepare: w => w.box.settings({ 'general.tray': isOn }) })
async function hasDot() {
  const [, dest, path] = await item()
  return gdbus(dest, path, 'org.freedesktop.DBus.Properties.Get', 'org.kde.StatusNotifierItem', 'IconPixmap').includes('0xff, 0xf0, 0xab, 0x50')
}
const quits = proc => until('Dominus to quit', () => proc.exitCode !== null || proc.signalCode !== null)
const closeMain = async t => {
  await t.page.evaluate(() => window.dominus.win.close()).catch(() => {})
  await until('the window to close', () => t.page.isClosed())
}

function desktops() {
  const get = name => gdbus('org.kde.KWin', '/VirtualDesktopManager', 'org.freedesktop.DBus.Properties.Get', 'org.kde.KWin.VirtualDesktopManager', name)
  const ids = text => text.match(/[0-9a-f]{8}-[0-9a-f-]{27}/g) ?? []
  const window = () => ids(gdbus('org.kde.KWin', '/WindowsRunner', 'org.kde.krunner1.Match', 'Dominus'))[0]
  const hasRunner = () => {
    try {
      gdbus('org.kde.KWin', '/WindowsRunner', 'org.kde.krunner1.Match', 'Dominus')
      return true
    } catch {
      return false
    }
  }
  return {
    hasRunner,
    add: () => gdbus('org.kde.KWin', '/VirtualDesktopManager', 'org.kde.KWin.VirtualDesktopManager.createDesktop', '1', 'two'),
    all: () => ids(get('desktops')),
    current: () => ids(get('current'))[0],
    go: id => gdbus('org.kde.KWin', '/VirtualDesktopManager', 'org.freedesktop.DBus.Properties.Set', 'org.kde.KWin.VirtualDesktopManager', 'current', `<'${id}'>`),
    ofWindow: () => gdbus('org.kde.KWin', '/KWin', 'org.kde.KWin.getWindowInfo', window()).match(/'desktops': <\['([^']+)'\]>/)?.[1],
  }
}

test('the icon outlives the window, opens it again, and brings it to the desktop you are on', { skip }, async t0 => {
  await startHost()
  const t = await open(true)
  try {
    const { app } = t
    await item()
    await closeMain(t)
    await click()
    const page = await until('the window to open again', () => app.windows()[0])
    await page.getByTestId('connection').or(page.getByRole('button', { name: 'Expand sidebar' })).first().waitFor()
    const win = await app.browserWindow(page)
    const isFocused = () => win.evaluate(w => w.isFocused())
    await until('it to have the focus', isFocused)

    const d = onDesktop === 'kde' ? desktops() : null
    if (d && !d.hasRunner()) t0.diagnostic('KWin has no windows runner here, so the move to this desktop is not checked')
    else if (d) {
      d.add()
      const [one, two] = d.all()
      assert.equal(d.ofWindow(), one)
      d.go(two)
      await until('the window to be left behind', async () => !(await isFocused()))
      await click()
      await until('it to have the focus here', isFocused)
      assert.deepEqual([d.current(), d.ofWindow()], [two, two])
    }
    assert.equal(app.windows().length, 1)
  } finally {
    await t.close()
    await stopHost()
  }
})

test('the icon has an orange dot until no approval waits and no agent needs you', { skip }, async () => {
  await startHost()
  const t = await open(true)
  try {
    await until('the dot', hasDot)
    const { proposals } = (await t.d.get('/v1/snapshot')).body
    const replies = await Promise.all(proposals.map(p => t.d.post(`/v1/proposals/${p.id}/reject`)))
    assert.ok(replies.length && replies.every(r => r.status === 200))
    await until('only the agent to be left', async () => (await t.d.get('/v1/snapshot')).body.counts.proposals === 0)
    assert.equal(await hasDot(), true)
    const session = join(t.w.box.claude, 'sessions', 's-perm.json')
    t.w.box.write(session, { ...JSON.parse(readFileSync(session, 'utf8')), status: 'busy', statusUpdatedAt: Date.now() })
    await until('the dot to go', async () => !(await hasDot()))
  } finally {
    await t.close()
    await stopHost()
  }
})

test('with no tray to sit in, or with the setting off, closing the window quits', { skip }, async () => {
  const bare = await open(true)
  const bareProc = bare.app.process()
  try {
    await closeMain(bare)
    await quits(bareProc)
  } finally {
    await bare.close()
  }
  await startHost()
  const off = await open(false)
  const offProc = off.app.process()
  try {
    await closeMain(off)
    await quits(offProc)
    assert.equal(said.trim(), 'ready')
  } finally {
    await off.close()
    await stopHost()
  }
})

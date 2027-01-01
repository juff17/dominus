import assert from 'node:assert/strict'
import { after, afterEach, before, test } from 'node:test'
import { launch, onDesktop, until } from './harness.mjs'

const SESSION = { kind: 'agent', id: 's-work' }
let t
let app

before(async () => {
  t = await launch()
  app = t.app
})

after(async () => {
  await t?.close()
})

afterEach(async () => {
  await app.evaluate(({ BrowserWindow }) => {
    for (const w of BrowserWindow.getAllWindows()) if (w.webContents.getURL().includes('#pop/')) w.close()
  })
  await until('the pop-outs to close', () => pages().every(p => p.url().indexOf('#pop/') < 0))
})

const pages = () => app.windows()
const main = () => pages().find(p => !p.url().includes('#pop/'))
const popped = hash => pages().filter(p => p.url().endsWith(`#${hash}`))
const popOut = (page, address) => page.evaluate(a => window.dominus.win.popOut(a), address)
const listed = page => page.evaluate(() => window.dominus.win.list())
const ready = page => page.getByTestId('connection').or(page.getByRole('button', { name: 'Expand sidebar' })).or(page.getByTestId('pop-title')).first().waitFor()

async function opened(address, hash) {
  assert.equal(await popOut(main(), address), '')
  const page = await until(`the window at ${hash}`, () => popped(hash)[0])
  await ready(page)
  return page
}

const shell = page => page.evaluate(() => {
  globalThis.heard = ''
  window.dominus.pty.onData((id, text) => id === 'same' && (globalThis.heard += text))
  return window.dominus.pty.open('same', ['cat'], '', 80, 24)
})
const says = async (page, text) => {
  await page.evaluate(x => window.dominus.pty.write('same', `${x}\r`), text)
  await until(`the echo of ${text}`, () => page.evaluate(x => globalThis.heard.includes(x), text))
}
const sizeOf = (page, what) => app.browserWindow(page).then(w => w.evaluate((win, name) => win[name](), what))

test('a terminal keeps running while another window with the same terminal id reloads and closes', async () => {
  const pop = await opened(SESSION, 'pop/agent/s-work')
  await shell(main())
  await shell(pop)
  await says(main(), 'one')
  await says(pop, 'two')
  assert.equal(await main().evaluate(() => globalThis.heard.includes('two')), false)
  await pop.reload()
  await ready(pop)
  await says(main(), 'three')
  await shell(pop)
  await main().reload()
  await ready(main())
  await says(pop, 'four')
  await shell(main())
  await pop.close()
  await says(main(), 'five')
  await main().evaluate(() => window.dominus.pty.close('same'))
})

test('a pop-out hears live updates and opens small', async () => {
  const pop = await opened({ ...SESSION, tab: 'changes' }, 'pop/agent/s-work/changes')
  await pop.getByTestId('pop-title').filter({ hasText: 'parser' }).waitFor()
  assert.deepEqual(await sizeOf(pop, 'getSize'), [900, 640])
  assert.deepEqual(await sizeOf(pop, 'getMinimumSize'), [420, 300])
})

test('the window buttons act on their own window', { skip: !onDesktop && !!process.env.DISPLAY && 'Xvfb has no window manager to maximize a window' }, async () => {
  const pop = await opened({ kind: 'page', page: 'hub' }, 'pop/page/hub')
  await pop.evaluate(() => {
    globalThis.told = []
    window.dominus.win.onMaximized(v => globalThis.told.push(v))
  })
  await main().evaluate(() => {
    globalThis.told = []
    window.dominus.win.onMaximized(v => globalThis.told.push(v))
  })
  const wasMaximized = await main().evaluate(() => window.dominus.win.isMaximized())
  await pop.evaluate(() => window.dominus.win.maximize())
  await until('the pop-out to maximize', () => sizeOf(pop, 'isMaximized'))
  await until('the pop-out to hear it', () => pop.evaluate(() => globalThis.told.includes(true)))
  assert.equal(await pop.evaluate(() => window.dominus.win.isMaximized()), true)
  assert.equal(await main().evaluate(() => window.dominus.win.isMaximized()), wasMaximized)
  assert.deepEqual(await main().evaluate(() => globalThis.told), [])
  await pop.evaluate(() => window.dominus.win.close()).catch(() => {})
  await until('the pop-out to close', () => popped('pop/page/hub').length === 0)
  assert.equal((await listed(main())).length, 1)
})

test('the same thing pops out once and comes to the front as it was, and the list says what is open', async () => {
  const pop = await opened(SESSION, 'pop/agent/s-work')
  await shell(pop)
  await opened({ kind: 'page', page: 'board' }, 'pop/page/board')
  await main().evaluate(() => {
    globalThis.lists = []
    window.dominus.win.onList(v => globalThis.lists.push(v.length))
  })
  assert.equal(await popOut(main(), SESSION), '')
  await until('one window for the session', () => popped('pop/agent/s-work').length === 1)
  await until('it to have the focus', () => sizeOf(pop, 'isFocused'))
  await says(pop, 'kept')
  assert.deepEqual((await listed(main())).map(w => w.address).sort((a, b) => Number(!!a) - Number(!!b) || a.kind.localeCompare(b.kind)), [null, SESSION, { kind: 'page', page: 'board' }])
  await popped('pop/page/board')[0].close()
  await until('the list to say so', () => main().evaluate(() => globalThis.lists.at(-1) === 2))
})

test('a page outside the list is refused', async () => {
  for (const address of [{ kind: 'page', page: 'settings' }, { kind: 'agent', id: '../x' }, 'file:///etc/passwd']) assert.match(await popOut(main(), address), /can’t open/)
  assert.equal((await listed(main())).length, 1)
})

test('the main window closes on its own, and starting Dominus again brings it back', async () => {
  const pop = await opened(SESSION, 'pop/agent/s-work')
  await shell(pop)
  await main().evaluate(() => window.dominus.win.close()).catch(() => {})
  await until('the main window to close', () => !main())
  await says(pop, 'still here')
  assert.deepEqual((await listed(pop)).map(w => w.address), [SESSION])
  await app.evaluate(({ app: a }) => void a.emit('second-instance'))
  await ready(await until('the main window to come back', main))
  assert.deepEqual((await listed(pop)).map(w => w.address), [SESSION, null])
})

test('the main window loads again after its page crashed, closes when it crashes again, and starting Dominus then opens a new one', async () => {
  const pop = await opened(SESSION, 'pop/agent/s-work')
  const mains = () =>
    app.evaluate(({ BrowserWindow }) =>
      Promise.all(
        BrowserWindow.getAllWindows()
          .filter(w => !w.webContents.getURL().includes('#pop/'))
          .map(async w => ({ id: w.id, isDrawn: !w.webContents.isCrashed() && (await w.webContents.executeJavaScript("Boolean(document.querySelector('[data-testid=titlebar]'))")) })),
      ),
    )
  const crash = async () => {
    await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows().find(w => !w.webContents.getURL().includes('#pop/'))
      globalThis.crashed = new Promise(done => win.webContents.once('render-process-gone', done))
      win.webContents.forcefullyCrashRenderer()
      return globalThis.crashed.then(() => {})
    })
  }
  const [{ id }] = await mains()
  await crash()
  await until('the same window to draw its page again', async () => (await mains()).some(w => w.id === id && w.isDrawn))
  await crash()
  await until('the window to close', async () => (await mains()).length === 0)
  assert.deepEqual((await listed(pop)).map(w => w.address), [SESSION])
  await app.evaluate(({ app: a }) => void a.emit('second-instance'))
  const [fresh] = await until('a new main window', async () => {
    const now = await mains()
    return now.some(w => w.isDrawn) && now
  })
  assert.notEqual(fresh.id, id)
})

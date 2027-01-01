import { mkdirSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { _electron } from '@playwright/test'
import { world } from '../../tests/e2e/world.mjs'
import { PAGES } from '../../backend/settings/pages.ts'

const APP = join(import.meta.dirname, '..')
const SHOTS = join(APP, 'test-results', 'shots')
const PAGES_KEY = 'dominus.sidebar.pages'
export const onDesktop = process.env.DOMINUS_TEST_DESKTOP ?? ''
export const isHeadless = !process.env.DISPLAY && !onDesktop

export const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

export async function until(what, fn, ms = 15000) {
  const end = Date.now() + ms
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`)
    await sleep(150)
  }
}

export const clickToClose = button =>
  button.click().catch(err => {
    if (!/has been closed/.test(err.message)) throw err
  })

export async function holdsPlace(scroller, seen, older) {
  const topAfter = async scrollTo =>
    scroller.evaluate(
      (el, [row, to]) => {
        if (to !== null) el.scrollTo(0, to)
        return row.getBoundingClientRect().top
      },
      [await seen.elementHandle(), scrollTo],
    )
  const was = await topAfter(60)
  await older.waitFor({ state: 'attached', timeout: 5000 })
  const moved = Math.abs((await topAfter(null)) - was)
  if (moved > 2) throw new Error(`what was on screen moved ${moved} px when the older part came in`)
}

export async function commentSource(page) {
  await page.getByRole('region', { name: 'Comment', exact: true }).getByText('Markdown', { exact: true }).click()
  return page.getByLabel('Body')
}

export const showWindow = (page, isSeen) =>
  page.evaluate(seen => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (seen ? 'visible' : 'hidden') })
    document.dispatchEvent(new Event('visibilitychange'))
  }, isSeen)

export const clickInRow = (row, button) =>
  until('a button that shows while its row has the focus', async () => {
    await row.focus()
    return button.click({ timeout: 1000 }).then(
      () => true,
      err => {
        if (err.name !== 'TimeoutError') throw err
        return false
      },
    )
  })

export async function draftWriter(w, d, id) {
  const { args } = await w.waitCall(c => c.args[0] === '--session-id' && c.args.at(-1).includes(`write draft ${id}`), 'draft writer')
  await until('the writer', async () => (await d.get('/v1/snapshot')).body.agents.some(a => a.id === args[1] && a.jobId))
  const token = readFileSync(join(w.box.env.XDG_RUNTIME_DIR, 'agent-hub', 'mcp.token'), 'utf8').trim()
  const { pid } = JSON.parse(readFileSync(join(w.box.claude, 'sessions', `${args[1]}.json`), 'utf8'))
  return async (version, title, body, more = {}) => {
    const r = await d.call('POST', `/v1/tickets/drafts/${id}/versions`, { version, title, body, ...more }, { authorization: `Bearer ${token}`, 'dominus-caller': String(pid) })
    if (r.status >= 300) throw new Error(`the draft was not saved: ${JSON.stringify(r.body)}`)
  }
}

export async function launch({ args = [], env = {}, prepare = w => {}, begin = async w => {} } = {}) {
  const w = await world()
  let d
  let app
  let pid
  let page
  let stderr = ''
  const live = () => page.getByTestId('connection').filter({ hasText: 'live' }).waitFor()
  const setPages = async saved => {
    const isSet = await page.evaluate(([key, to]) => localStorage.getItem(key) === to && !document.querySelector('.nav-more'), [PAGES_KEY, saved])
    if (isSet) return
    await page.evaluate(([key, to]) => localStorage.setItem(key, to), [PAGES_KEY, saved])
    await page.reload()
    await live()
  }
  const painted = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => setTimeout(done))))
  const drawn = async () => {
    const isDrawn = await Promise.race([painted().then(() => true), sleep(60_000, false, { ref: false })])
    if (!isDrawn) throw new Error('the window drew nothing for a minute')
  }
  const allPages = () => setPages(PAGES.map(p => `+${p.id}`).join(','))
  const start = async () => {
    const display = onDesktop ? ['--ozone-platform=wayland', '--disable-gpu'] : isHeadless ? ['--ozone-platform=headless', '--disable-gpu', '--ozone-override-screen-size=1600,1000'] : []
    app = await _electron.launch({
      executablePath: join(APP, 'node_modules', 'electron', 'dist', 'electron'),
      args: ['--no-sandbox', ...display, ...args, `--user-data-dir=${join(w.root, 'electron')}`, APP],
      env: { ...w.env, ...(onDesktop ? { WAYLAND_DISPLAY: process.env.WAYLAND_DISPLAY } : isHeadless ? {} : { DISPLAY: process.env.DISPLAY }), SHELL: '/bin/sh', DOMINUS_REPO: join(APP, '..'), ELECTRON_DISABLE_SECURITY_WARNINGS: '1', ...env },
    })
    pid = app.process().pid
    app.process().stderr?.on('data', b => (stderr += b))
    app.process().on('exit', (code, signal) => code !== 0 && console.error(`electron exited ${code} ${signal}:\n${stderr.slice(-3000)}`))
    page = await app.firstWindow()
    page.on('dialog', dialog => void dialog.accept())
    page.on('crash', () => console.error('renderer crashed'))
    page.on('pageerror', e => console.error('page error', e))
    page.on('console', m => m.type() === 'error' && console.error('console', m.text()))
    await live()
    await allPages()
    await drawn()
    await app.evaluate(({ ipcMain }) => {
      const handlers = ipcMain._invokeHandlers
      const real = handlers.get('api:call')
      globalThis.apiCalls = []
      handlers.set('api:call', async (e, method, path, ...rest) => {
        const asked = { what: `${method} ${path}`, isDone: false }
        globalThis.apiCalls.push(asked)
        try {
          return await real(e, method, path, ...rest)
        } finally {
          asked.isDone = true
        }
      })
    })
  }
  const asked = part => app.evaluate((_, p) => globalThis.apiCalls.filter(c => c.what.includes(p)).length, part)
  const heard = part => app.evaluate((_, p) => globalThis.apiCalls.filter(c => c.isDone && c.what.includes(p)).length, part)
  try {
    prepare(w)
    d = await w.dominusd()
    await begin(w)
    await start()
  } catch (err) {
    console.error(`the app did not start: ${err?.stack ?? err}\nelectron stderr:\n${stderr.slice(-3000)}`)
    try {
      if (pid) process.kill(-pid, 'SIGKILL')
      else app?.process().kill('SIGKILL')
    } catch (killErr) {
      if (killErr.code !== 'ESRCH') console.error('could not kill electron', killErr)
    }
    await w.close()
    throw err
  }

  mkdirSync(SHOTS, { recursive: true })
  return {
    w,
    d,
    app,
    page,
    shot: name => (isHeadless ? undefined : page.screenshot({ path: join(SHOTS, `${name}.png`) })),
    nav: name => page.locator(`nav[aria-label=Dominus] [data-screen=${name}]`).click(),
    allPages,
    defaultPages: () => setPages(''),
    toast: () => page.getByTestId('toast'),
    view: (name, screen = 'Monitor') => page.getByRole('tablist', { name: `${screen} views` }).getByRole('tab', { name: new RegExp(`^${name}`) }),
    painted,
    drawn,
    catchUp: async () => {
      const { body } = await d.get('/v1/snapshot')
      await app.evaluate(({ BrowserWindow }, data) => BrowserWindow.getAllWindows()[0].webContents.send('api:event', { type: 'snapshot', data }), body)
    },
    asked,
    heard,
    settled: () =>
      until('the app to hear back on all it asked', async () => {
        const quiet = () => app.evaluate(() => (globalThis.apiCalls.every(c => c.isDone) ? globalThis.apiCalls.length : -1))
        const n = await quiet()
        await painted()
        return n >= 0 && (await quiet()) === n
      }),
    holdUploads: async () => {
      await app.evaluate(({ ipcMain }) => {
        const handlers = ipcMain._invokeHandlers
        const real = handlers.get('api:upload')
        const held = new Promise(resolve => {
          globalThis.releaseUploads = () => {
            handlers.set('api:upload', real)
            resolve()
          }
        })
        handlers.set('api:upload', async (...args) => {
          await held
          return real(...args)
        })
      })
      return () => app.evaluate(() => globalThis.releaseUploads())
    },
    holdReplies: async (ending, verb = 'GET') => {
      await app.evaluate(({ ipcMain }, { end, only }) => {
        const handlers = ipcMain._invokeHandlers
        const real = handlers.get('api:call')
        globalThis.heldReplies = 0
        const held = new Promise(resolve => {
          globalThis.releaseReplies = () => {
            handlers.set('api:call', real)
            resolve()
          }
        })
        handlers.set('api:call', async (e, method, path, ...rest) => {
          const reply = await real(e, method, path, ...rest)
          if (method === only && path.endsWith(end)) {
            globalThis.heldReplies++
            await held
          }
          return reply
        })
      }, { end: ending, only: verb })
      const isHeld = () => until(`a reply to ${verb} ${ending} to be held`, () => app.evaluate(() => globalThis.heldReplies > 0))
      const release = async () => {
        await isHeld()
        await app.evaluate(() => globalThis.releaseReplies())
      }
      return Object.assign(release, { isHeld })
    },
    failOnce: (verb, part) =>
      app.evaluate(({ ipcMain }, { only, has }) => {
        const handlers = ipcMain._invokeHandlers
        const real = handlers.get('api:call')
        handlers.set('api:call', async (e, method, path, ...rest) => {
          if (method !== only || !path.includes(has)) return real(e, method, path, ...rest)
          handlers.set('api:call', real)
          return { status: 0, type: '', body: { title: 'socket hang up' } }
        })
      }, { only: verb, has: part }),
    async answer(yes = true) {
      const q = page.getByRole('alertdialog')
      await q.waitFor()
      const text = (await q.locator('p').innerText()).trim()
      await (yes ? q.getByRole('button').last() : q.getByRole('button', { name: 'Cancel' })).click()
      await q.waitFor({ state: 'detached' })
      return text
    },
    async more(name, inside = page) {
      await inside.getByRole('button', { name: 'More actions' }).click()
      await inside.getByRole('menuitem', { name }).click()
    },
    async escape() {
      for (let i = 0; i < 3 && (await page.locator('.scrim').count()); i++) await page.keyboard.press('Escape')
    },
    async restart() {
      await app.close()
      await start()
      return page
    },
    async close() {
      if (process.env.DESKTOP_TEST_LOG) {
        for (const f of readdirSync(w.root, { recursive: true })) if (String(f).endsWith('desktop.log')) console.error(readFileSync(join(w.root, String(f)), 'utf8').slice(-6000))
      }
      const shut = await Promise.race([app.close().then(() => true), sleep(15000, false, { ref: false })])
      if (!shut) {
        console.error('electron would not close: killed')
        app.process().kill('SIGKILL')
      }
      try {
        if (pid) process.kill(-pid, 'SIGKILL')
      } catch (err) {
        if (err.code !== 'ESRCH') throw err
      }
      await w.close()
    },
  }
}

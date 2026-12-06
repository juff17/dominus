// What the desktop tests share: the fake world of tests/e2e/world.mjs with
// its dominusd, and the real Electron app on it, driven by Playwright. On a
// private X display (tests/xvfb.sh) when there is one, else headless, which
// takes no screenshots.

import { mkdirSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { _electron } from '@playwright/test'
import { world } from '../../tests/e2e/world.mjs'

const APP = join(import.meta.dirname, '..')
const SHOTS = join(APP, 'test-results', 'shots')
export const isHeadless = !process.env.DISPLAY

export async function until(what, fn, ms = 15000) {
  const end = Date.now() + ms
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`)
    await sleep(150)
  }
}

// The world, its dominusd, and the app on them, once the app is live.
// `args` and `env` add to Electron's, to open it on another display.
// `prepare` changes the world before dominusd starts, such as dropping a
// Jira key from w.env to show Tickets' setup.
export async function launch({ args = [], env = {}, prepare = w => {} } = {}) {
  const w = await world()
  prepare(w)
  const d = await w.dominusd()
  // Headless, the screen is 1×1 and the window shrinks to its minimum, too
  // narrow for side-by-side views; give it Xvfb's screen (tests/xvfb.sh).
  const display = isHeadless ? ['--ozone-platform=headless', '--disable-gpu', '--ozone-override-screen-size=1600,1000'] : []
  const app = await _electron.launch({
    executablePath: join(APP, 'node_modules', 'electron', 'dist', 'electron'),
    args: ['--no-sandbox', ...display, ...args, `--user-data-dir=${join(w.root, 'electron')}`, APP],
    env: { ...w.env, ...(isHeadless ? {} : { DISPLAY: process.env.DISPLAY }), SHELL: '/bin/sh', DOMINUS_REPO: join(APP, '..'), ELECTRON_DISABLE_SECURITY_WARNINGS: '1', ...env },
  })
  // Taken now: once the app has closed, Playwright no longer hands out its process.
  const pid = app.process().pid
  let stderr = ''
  app.process().stderr?.on('data', b => (stderr += b))
  app.process().on('exit', (code, signal) => code !== 0 && console.error(`electron exited ${code} ${signal}:\n${stderr.slice(-3000)}`))
  const page = await app.firstWindow()
  page.on('dialog', dialog => void dialog.accept())
  page.on('crash', () => console.error('renderer crashed'))
  page.on('pageerror', e => console.error('page error', e))
  page.on('console', m => m.type() === 'error' && console.error('console', m.text()))
  await page.getByTestId('connection').filter({ hasText: 'live' }).waitFor()

  mkdirSync(SHOTS, { recursive: true })
  return {
    w,
    d,
    app,
    page,
    shot: name => (isHeadless ? undefined : page.screenshot({ path: join(SHOTS, `${name}.png`) })),
    nav: name => page.locator(`nav[aria-label=Dominus] [data-screen=${name}]`).click(),
    toast: () => page.getByTestId('toast'),
    // Answers the app's yes-or-no question (ask() in api.ts), by its buttons.
    async answer(yes = true) {
      const q = page.getByRole('alertdialog')
      await q.waitFor()
      const text = (await q.locator('p').innerText()).trim()
      await (yes ? q.getByRole('button').last() : q.getByRole('button', { name: 'Cancel' })).click()
      await q.waitFor({ state: 'detached' })
      return text
    },
    // Closes whatever dialog is open.
    async escape() {
      for (let i = 0; i < 3 && (await page.locator('.scrim').count()); i++) await page.keyboard.press('Escape')
    },
    async close() {
      // The app's own log, for whatever a failing test needs to see.
      if (process.env.DESKTOP_TEST_LOG) {
        for (const f of readdirSync(w.root, { recursive: true })) if (String(f).endsWith('desktop.log')) console.error(readFileSync(join(w.root, String(f)), 'utf8').slice(-6000))
      }
      // One that won't close (a test that failed half way) is killed, so
      // the run goes on rather than waiting out its timeout.
      const shut = await Promise.race([app.close().then(() => true), sleep(15000).then(() => false)])
      if (!shut) {
        console.error('electron would not close: killed')
        app.process().kill('SIGKILL')
      }
      // An Electron that crashed (its GPU process gone, under xvfb) leaves
      // its zygotes behind, holding its stderr open, and the test file would
      // never end. Playwright starts it as a process group of its own: what's
      // left of the group goes too. None left is the usual case.
      try {
        if (pid) process.kill(-pid, 'SIGKILL')
      } catch (err) {
        if (err.code !== 'ESRCH') throw err
      }
      await w.close()
    },
  }
}

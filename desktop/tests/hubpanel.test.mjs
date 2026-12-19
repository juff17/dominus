import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { launch, until } from './harness.mjs'

let w
let page
let shot
let nav
let t

before(async () => {
  t = await launch()
  ;({ w, page, shot, nav } = t)
})

after(async () => {
  await t?.close()
})

test('Hub: a session opens on its Session tab, with its changes one tab away', async () => {
  const api = join(w.root, 'projects', 'api')
  const git = (...a) => {
    const r = spawnSync('git', ['-C', api, '-c', 'user.name=Test', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
  }
  writeFileSync(join(api, 'a.ts'), 'const a = 1\n')
  git('add', '.')
  git('commit', '-qm', 'Start')
  writeFileSync(join(api, 'a.ts'), 'const a = 2\n')
  try {
    await nav('hub')
    await page.getByRole('button', { name: 'Open login-bug' }).first().click()
    const panel = page.locator('.hub-peek')
    const session = panel.getByRole('tab', { name: 'Session' })
    const changes = panel.getByRole('tab', { name: /^Changes/ })
    await session.waitFor()
    assert.equal(await session.getAttribute('aria-selected'), 'true')
    await panel.locator('.term').waitFor()
    await shot('hub-panel-session')

    await changes.click()
    await until('the diff', async () => /const a = 2/.test(await panel.getByTestId('diff-body').innerText()))
    assert.equal(await panel.locator('.term').isVisible(), false)
    await shot('hub-panel-changes')

    await panel.getByRole('button', { name: /^Compare/ }).click()
    await shot('hub-panel-compare')
    await panel.getByRole('menu').waitFor()
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => setTimeout(done))))
    await page.keyboard.press('Escape')
    await until('the compare menu to close', async () => (await panel.getByRole('menu').count()) === 0)
    assert.equal(await panel.count(), 1)

    await session.click()
    await panel.locator('.term').waitFor()
    await changes.click()
    await panel.getByRole('button', { name: 'Open session' }).click()
    await page.getByTestId('session-title').filter({ hasText: 'login-bug' }).waitFor()
    assert.equal(await page.getByRole('tab', { name: /^Changes/ }).getAttribute('aria-selected'), 'true')
  } finally {
    rmSync(join(api, 'a.ts'))
  }
})

test('Hub: a monitor opens in the panel, with its events and chat', async () => {
  await nav('hub')
  await page.locator('.hub').getByRole('button', { name: /^Open .*#77$/ }).first().click()
  const panel = page.locator('.hub-peek[data-peek=monitor]')
  await panel.getByRole('region', { name: 'Events' }).waitFor()
  await panel.getByRole('region', { name: 'Chat' }).waitFor()
  await shot('hub-panel-monitor')

  await panel.getByRole('button', { name: 'Events only' }).click()
  await panel.getByRole('button', { name: 'Show Chat' }).click()
  await panel.getByRole('button', { name: 'Open in Monitors' }).click()
  await page.locator('[aria-label="Running monitors"] [data-monitor="s-mon:t1"][aria-current=page]').waitFor()
})

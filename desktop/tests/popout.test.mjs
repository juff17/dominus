import assert from 'node:assert/strict'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, afterEach, before, test } from 'node:test'
import { clickToClose, isHeadless, launch, until } from './harness.mjs'
import { measure } from './measure.mjs'

let t
let app
let main

before(async () => {
  t = await launch()
  ;({ app, page: main } = t)
})

after(async () => {
  await t?.close()
})

const pops = () => app.windows().filter(p => p.url().includes('#pop/'))
const popAt = async hash => {
  const page = await until(`the window at ${hash}`, () => pops().find(p => p.url().endsWith(`#pop/${hash}`)))
  await page.getByTestId('pop-title').waitFor()
  return page
}
const closed = () => until('the pop-outs to close', () => pops().length === 0)

afterEach(async () => {
  await main.evaluate(async () => {
    for (const w of await window.dominus.win.list()) if (w.address) window.dominus.win.closePopout(w.id)
  })
  await closed()
})

const row = id => main.locator(`aside[aria-label=Agents] [data-agent=${id}]`)
const session = async (id, title) => {
  await t.nav('session')
  await row(id).click()
  await main.getByTestId('session-title').filter({ hasText: title }).waitFor()
  await main.getByRole('tab', { name: 'Terminal', exact: true }).click()
}
const attached = (page, job) => until(`${job} in this window`, async () => new RegExp(`attached to ${job}`).test(await page.getByTestId('terminal').innerText().catch(() => '')))
const popButton = (page, name) => page.getByRole('button', { name: `Open ${name} in its own window` })
const elsewhere = page => page.getByTestId('elsewhere')

test('a session pops out, its terminal moves there and Bring it back returns it', async () => {
  await session('s-work', 'parser')
  await attached(main, 'job-work')
  await popButton(main, 'parser').click()
  const pop = await popAt('agent/s-work/terminal')
  await attached(pop, 'job-work')
  await elsewhere(main).getByText('This terminal is open in its own window.').waitFor()
  assert.equal(await pop.title(), 'parser · Terminal — Dominus')
  assert.equal(await pop.getByRole('navigation', { name: 'Dominus' }).count(), 0)
  await t.shot('popout-main')
  if (!isHeadless) await pop.screenshot({ path: 'test-results/shots/popout-session.png' })
  await elsewhere(main).getByRole('button', { name: 'Bring it back' }).click()
  await closed()
  await attached(main, 'job-work')
})

test('the arrow in a pop-out takes it back to the main window at the same tab', async () => {
  await session('s-work', 'parser')
  await popButton(main, 'parser').click()
  const pop = await popAt('agent/s-work/terminal')
  await pop.getByRole('tab', { name: 'Shell' }).click()
  await until('the list to follow the tab', () => main.evaluate(() => window.dominus.win.list().then(l => l.some(w => w.address?.tab === 'shell'))))
  await t.nav('board')
  await clickToClose(pop.getByRole('button', { name: 'Bring it back to the main window' }))
  await closed()
  await main.getByTestId('session-title').filter({ hasText: 'parser' }).waitFor()
  assert.equal(await main.getByRole('tab', { name: 'Shell' }).getAttribute('aria-selected'), 'true')
})

test('Changes pops out beside a terminal that stays in the main window, and a note typed there reaches it', async () => {
  await session('s-work', 'parser')
  await attached(main, 'job-work')
  await main.getByRole('tab', { name: /^Changes/ }).click()
  await popButton(main, 'parser').click()
  const pop = await popAt('agent/s-work/changes')
  await main.getByRole('tab', { name: 'Terminal', exact: true }).click()
  await attached(main, 'job-work')
  assert.equal(await elsewhere(main).count(), 0)
  assert.equal(await pop.evaluate(() => window.dominus.terminals.type('s-work', 'from the other window', true)), '')
  await until('the note in the main window', async () => /from the other window/.test(await main.getByTestId('terminal').innerText()))
  await pop.getByRole('tab', { name: 'Terminal', exact: true }).click()
  await attached(pop, 'job-work')
  await elsewhere(main).waitFor()
  await pop.getByRole('tab', { name: /^Changes/ }).click()
  await attached(main, 'job-work')
})

test('a pop-out keeps its terminal while you look at its other tabs', async () => {
  await session('s-work', 'parser')
  await popButton(main, 'parser').click()
  const pop = await popAt('agent/s-work/terminal')
  await attached(pop, 'job-work')
  await t.nav('board')
  await pop.getByTestId('terminal').click()
  await pop.keyboard.type('kept here')
  await until('the typed text', async () => /kept here/.test(await pop.getByTestId('terminal').innerText()))
  const opened = () => t.w.calls('claude-calls').filter(c => c.args[0] === 'attach').length
  const before = opened()
  await pop.getByRole('tab', { name: /^Changes/ }).click()
  await until('the window list to follow', () => main.evaluate(() => window.dominus.win.list().then(l => l.some(w => w.address?.tab === 'changes'))))
  await pop.getByRole('tab', { name: 'Terminal', exact: true }).click()
  await until('the terminal to take the keys again', () => pop.getByTestId('terminal').evaluate(el => el.contains(document.activeElement)))
  await pop.keyboard.type(' still')
  await until('the same terminal to take more', async () => /kept here still/.test(await pop.getByTestId('terminal').innerText()))
  assert.equal(opened(), before)
})

test('a shell moves to the pop-out too', async () => {
  await session('s-work', 'parser')
  await main.getByRole('tab', { name: 'Shell' }).click()
  await main.getByTestId('terminal').waitFor()
  await popButton(main, 'parser').click()
  const pop = await popAt('agent/s-work/shell')
  await pop.getByTestId('terminal').waitFor()
  await elsewhere(main).getByRole('button', { name: 'Bring it back' }).click()
  await closed()
  await main.getByTestId('terminal').waitFor()
})

test('Log in on a page in its own window opens the login there, and it can be closed', async t0 => {
  const gh = join(t.w.root, 'bin', 'gh')
  const works = readFileSync(gh, 'utf8')
  t0.after(async () => {
    writeFileSync(gh, works)
    await t.d.call('POST', '/v1/prs/refresh?wait=true')
  })
  writeFileSync(gh, '#!/bin/sh\necho "To get started with GitHub CLI, please run:  gh auth login" >&2\nexit 4\n')
  await t.d.call('POST', '/v1/prs/refresh?wait=true')
  await main.locator('nav[aria-label=Dominus] [data-screen=monitors]').click({ modifiers: ['Control'] })
  const pop = await popAt('page/monitors')
  await pop.getByRole('tablist', { name: 'Monitor views' }).getByRole('tab', { name: /^PRs/ }).click()
  await pop.locator('[data-host-problem=auth]').getByRole('button', { name: 'Log in' }).first().click()
  const panel = pop.getByTestId('terminal-panel')
  await panel.and(pop.locator('.open')).waitFor()
  await panel.getByRole('tab', { name: /^Log in to / }).waitFor()
  assert.equal(await main.getByTestId('terminal-panel').count(), 0)
  await panel.getByRole('button', { name: /^Close Log in to / }).click()
  await panel.waitFor({ state: 'detached' })
})

test('a page in its own window leaves a terminal where it is until you ask for it', async () => {
  await session('s-work', 'parser')
  await attached(main, 'job-work')
  await main.locator('nav[aria-label=Dominus] [data-screen=session]').click({ modifiers: ['Control'] })
  const pop = await popAt('page/session')
  await pop.locator('aside[aria-label=Agents] [data-agent=s-work]').waitFor()
  await t.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(x => x.webContents.getURL().includes('page/session'))?.setContentSize(480, 640))
  await until('a narrow window', () => pop.evaluate(() => innerWidth === 480))
  assert.deepEqual(await pop.evaluate(measure), [])
  await pop.locator('aside[aria-label=Agents] [data-agent=s-work]').click()
  await elsewhere(pop).getByText('This terminal is open in the main window.').waitFor()
  await elsewhere(pop).getByRole('button', { name: 'Show it here' }).click()
  await attached(pop, 'job-work')
  await elsewhere(main).getByText('This terminal is open in the Sessions window.').waitFor()
})

test('Ctrl+click and middle-click open a window, and the main window stays where it is', async () => {
  await t.nav('board')
  await main.locator('main[aria-label=Board] [data-agent=s-done]').first().click({ button: 'middle' })
  await popAt('agent/s-done')
  await main.locator('nav[aria-label=Dominus] [data-screen=todo]').click({ modifiers: ['Control'] })
  const todo = await popAt('page/todo')
  await todo.getByRole('main', { name: 'Todo' }).waitFor()
  assert.equal(await popButton(todo, 'Todo').count(), 0)
  await main.getByRole('main', { name: 'Board' }).waitFor()
  await main.locator('nav[aria-label=Dominus] [data-screen=settings]').click({ modifiers: ['Control'] })
  await main.getByRole('heading', { name: 'Settings' }).waitFor()
  assert.equal(pops().length, 2)
})

test('a link in a pop-out opens in the main window', async () => {
  await t.nav('todo')
  await main.locator('nav[aria-label=Dominus] [data-screen=board]').click({ modifiers: ['Control'] })
  const board = await popAt('page/board')
  await board.locator('.bar-tools').getByRole('radio', { name: 'List' }).waitFor()
  await board.locator('[data-agent=s-work]').first().click()
  await main.getByTestId('session-title').filter({ hasText: 'parser' }).waitFor()
  await board.getByRole('main', { name: 'Board' }).waitFor()
})

test('the windows menu lists every pop-out and closes them all', async () => {
  await t.nav('board')
  assert.equal(await main.getByRole('button', { name: /open windows?$/ }).count(), 0)
  await popButton(main, 'Board').click()
  await popAt('page/board')
  await main.locator('main[aria-label=Board] [data-agent=s-perm]').first().click({ modifiers: ['Control'] })
  await popAt('agent/s-perm')
  await main.getByRole('button', { name: '2 open windows' }).click()
  const menu = main.getByRole('menu', { name: 'Open windows' })
  await menu.getByRole('menuitem', { name: /flaky-test.*Terminal · needs you/ }).waitFor()
  await menu.getByRole('menuitem', { name: /Board.*Whole page/ }).waitFor()
  await t.shot('popout-menu')
  await menu.getByRole('menuitem', { name: 'Close all pop-outs' }).click()
  await closed()
  await main.getByRole('button', { name: /open windows?$/ }).waitFor({ state: 'detached' })
})

test('zooming a terminal is saved and changes the ones in other windows, and Ctrl+0 puts it back', async () => {
  const size = async () => (await t.d.get('/v1/settings')).body.sections.flatMap(x => x.rows).find(r => r.key === 'general.terminalTextSize')?.value
  const rowsOf = async term => (await term.isVisible()) && term.locator('.xterm-rows > div').count()
  await main.evaluate(() => window.dominus.win.popOut({ kind: 'agent', id: 's-work', tab: 'terminal' }))
  const pop = await popAt('agent/s-work/terminal')
  const there = pop.getByTestId('terminal')
  await main.keyboard.press('Control+Backquote')
  const here = main.getByTestId('panel-terminal')
  const before = await until('both terminals', async () => (await rowsOf(there)) && (await rowsOf(here)))
  await there.click()
  for (const _ of [1, 2, 3, 4]) await pop.keyboard.press('Control+Equal')
  await until('the size saved', async () => (await size()) === 17)
  await until('bigger text in the main window', async () => (await rowsOf(here)) < before)
  const zoomed = await rowsOf(there)
  await here.click()
  await main.keyboard.press('Control+Digit0')
  await until('the size back, in the pop-out too', async () => (await size()) === 13 && (await rowsOf(here)) === before && (await rowsOf(there)) > zoomed)
  await main.keyboard.press('Control+Backquote')
})

test('an agent that ends under an open shell says Ended, and its ring stops in both windows', async () => {
  const badge = main.locator('.session-name .badge')
  await session('s-work', 'parser')
  await main.getByRole('tab', { name: 'Shell' }).click()
  await main.getByTestId('terminal').waitFor()
  await popButton(main, 'parser').click()
  const pop = await popAt('agent/s-work/shell')
  const ring = pop.locator('.pop-title .turns')
  await ring.waitFor()
  assert.equal(await badge.innerText(), 'Working')
  const file = join(t.w.box.claude, 'sessions', 's-work.json')
  const kept = readFileSync(file, 'utf8')
  rmSync(file)
  try {
    await ring.waitFor({ state: 'detached' })
    await badge.filter({ hasText: 'Ended' }).waitFor()
    assert.equal(await badge.locator('.turns').count(), 0)
  } finally {
    writeFileSync(file, kept)
  }
})

test('a pop-out reloads into the same session', async () => {
  await session('s-work', 'parser')
  await popButton(main, 'parser').click()
  const pop = await popAt('agent/s-work/terminal')
  await attached(pop, 'job-work')
  await pop.reload()
  await attached(pop, 'job-work')
})

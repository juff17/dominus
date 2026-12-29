import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, beforeEach, test } from 'node:test'
import { launch, until } from './harness.mjs'

let page
let shot
let nav
let t

before(async () => {
  t = await launch()
  ;({ page, shot, nav } = t)
})

after(async () => {
  await t?.close()
})

beforeEach(async () => {
  await t.escape()
})

test('Sessions lists every monitor in a group under Idle that starts folded and opens a monitor inside Sessions or in Monitors', async () => {
  await nav('session')
  const side = page.locator('aside[aria-label=Agents]')
  await side.locator('[data-agent=s-perm]').click()
  const group = side.locator('[data-group=monitors]')
  const head = group.locator('.side-group-head')
  const row = group.locator('[data-monitor="s-mon:t1"]')
  await head.waitFor()
  assert.equal(await head.getAttribute('aria-expanded'), 'false')
  assert.equal(await row.count(), 0)
  const styleOf = name => side.locator(`[data-group=${name}] .side-group-head`).evaluate(n => ({ position: getComputedStyle(n).position, top: getComputedStyle(n).top }))
  assert.equal(await head.locator('.badge').getAttribute('data-tone'), 'watch')
  assert.deepEqual(await styleOf('monitors'), await styleOf('needs'), 'Monitors stays at the top like Needs you')
  await until('every group, in order', async () => (await side.locator('[data-group]').evaluateAll(ns => ns.map(n => n.dataset.group))).join() === 'needs,working,done,idle,monitors,past')
  assert.equal(await page.locator('aside[aria-label=Monitors]').count(), 0)
  await head.click()
  await row.waitFor()
  await shot('session-monitors')
  await row.click()
  const opened = page.locator('section[aria-label=Monitor]')
  await opened.getByRole('complementary', { name: 'Selected monitor' }).waitFor()
  await page.locator('aside[aria-label=Agents] [data-monitor="s-mon:t1"][aria-current=page]').waitFor()
  assert.equal(await side.locator('[data-agent][aria-current=page]').count(), 0)
  await shot('session-monitor')
  await nav('board')
  await nav('session')
  await opened.waitFor()
  await opened.getByRole('button', { name: 'Go to session' }).click()
  await page.getByTestId('session-title').filter({ hasText: /babysit-77|PR #77/ }).waitFor()
  await opened.waitFor({ state: 'detached' })
  await row.click()
  await opened.waitFor()
  await page.evaluate(() => document.activeElement?.blur())
  await page.mouse.move(700, 5)
  const go = await group.getByRole('button', { name: /in Monitors$/ }).boundingBox()
  const name = await row.locator('b').boundingBox()
  assert.ok(name.x + name.width <= go.x, 'the name stops before the icons on the open monitor')
  await row.hover()
  await row.locator('..').getByRole('button', { name: /in Monitors$/ }).click()
  await page.locator('[aria-label="Running monitors"] [data-monitor="s-mon:t1"][aria-current=page]').waitFor()
  await nav('board')
  await nav('session')
  await row.waitFor()
  await head.click()
  await row.waitFor({ state: 'detached' })
})

test('what a monitor waits on is reviewed and settled inside Sessions', async () => {
  await nav('session')
  const group = page.locator('aside[aria-label=Agents] [data-group=monitors]')
  const row = group.locator('[data-monitor="s-mon:t1"]')
  await group.locator('.side-group-head').click()
  await row.click()
  const opened = page.locator('section[aria-label=Monitor]')
  const waits = opened.getByRole('region', { name: 'To approve' })
  await waits.waitFor()
  const before = await waits.locator('.card').count()
  await shot('session-monitor-waits')
  await waits.locator('.card').filter({ hasText: 'Retry test:unit' }).getByRole('button', { name: 'Review' }).click()
  const asked = opened.locator('.run-approval').getByRole('heading', { name: /Retry test:unit/ })
  await asked.waitFor()
  assert.equal(await row.getAttribute('aria-current'), 'page')
  await shot('session-monitor-approval')
  await opened.getByRole('button', { name: 'Reject' }).click()
  await asked.waitFor({ state: 'detached' })
  await opened.locator('.run-approval').waitFor()
  await opened.getByRole('button', { name: 'Show Chat' }).click()
  await waits.waitFor()
  assert.equal(await waits.locator('.card').count(), before - 1)
  await group.locator('.side-group-head').click()
})

test('the Board counts monitors beside the lanes, and the count hides and shows them', async () => {
  await nav('board')
  const strip = page.locator('section[aria-label=Monitors]')
  const chip = page.getByRole('button', { name: '1 monitor', exact: true })
  await strip.waitFor()
  assert.equal(await strip.locator('[data-monitor]').count(), 1)
  assert.equal(await chip.getAttribute('data-tone'), 'watch')
  assert.equal(await chip.getAttribute('aria-pressed'), 'true')
  await shot('board-monitors')
  await chip.click()
  await strip.waitFor({ state: 'detached' })
  assert.equal(await chip.getAttribute('aria-pressed'), 'false')
  await chip.click()
  await strip.waitFor()
})

test('folded, the sidebar counts monitors too, and opens them in a list', async () => {
  await nav('board')
  await page.getByRole('button', { name: 'Collapse sidebar' }).click()
  try {
    const count = page.getByRole('button', { name: 'Monitors: 1', exact: true })
    const fly = page.getByRole('region', { name: 'Agents: Monitors' })
    await count.click()
    await fly.locator('[data-monitor="s-mon:t1"]').waitFor()
    assert.equal(await fly.locator('[data-monitor]').count(), 1)
    await shot('sidebar-fly-monitors')
    await fly.locator('[data-monitor="s-mon:t1"]').click()
    await page.locator('section[aria-label=Monitor]').getByRole('complementary', { name: 'Selected monitor' }).waitFor()
    await fly.waitFor({ state: 'detached' })
  } finally {
    await page.getByRole('button', { name: 'Expand sidebar' }).click()
  }
})

test('a monitor’s More actions menu opens over the pane: whole, with no scroll bar, and closed by Escape or a click away', async () => {
  rmSync(join(t.w.env.XDG_RUNTIME_DIR, 'agent-hub', 'approvals', '1005-jira-handed.json'))
  await nav('monitors')
  await page.locator('[data-monitor="s-mon:t1"]').click()
  const about = page.locator('.run-about')
  await about.getByRole('region', { name: 'Handed back' }).waitFor({ state: 'detached' })
  const more = about.getByRole('button', { name: 'More actions' })
  const menu = page.getByRole('menu', { name: 'More actions' })
  const room = () => about.evaluate(n => n.scrollHeight - n.clientHeight)
  await more.waitFor()
  const before = await room()
  await more.click()
  await menu.waitFor()
  await shot('monitor-more-actions')
  assert.equal(await room(), before)
  const covered = await menu.getByRole('menuitem').evaluateAll(items =>
    items
      .filter(n => {
        const { left, right, top, bottom } = n.getBoundingClientRect()
        return [top + 2, bottom - 2].some(y => !n.contains(document.elementFromPoint((left + right) / 2, y)))
      })
      .map(n => n.textContent),
  )
  assert.deepEqual(covered, [])
  const [button, box] = [await more.boundingBox(), await menu.boundingBox()]
  assert.ok(Math.abs(box.x + box.width - button.x - button.width) <= 1, 'the menu lines up with the button’s right edge')
  assert.ok(box.y >= button.y + button.height && box.y <= button.y + button.height + 8, 'the menu sits just under the button')
  await page.keyboard.press('Escape')
  await menu.waitFor({ state: 'detached' })
  await more.click()
  await menu.waitFor()
  await about.getByText('PR #77 pipeline').click()
  await menu.waitFor({ state: 'detached' })
})

test('Monitors is folded again after a restart, even when it was left open', async () => {
  const group = () => page.locator('aside[aria-label=Agents] [data-group=monitors]')
  const head = () => group().locator('.side-group-head')
  await nav('session')
  await head().waitFor()
  await page.evaluate(() => localStorage.setItem('dominus.sessions.group.monitors', 'open'))
  if ((await head().getAttribute('aria-expanded')) === 'false') await head().click()
  await group().locator('[data-monitor]').first().waitFor()
  page = await t.restart()
  await nav('session')
  await head().waitFor()
  assert.equal(await head().getAttribute('aria-expanded'), 'false')
  assert.equal(await group().locator('[data-monitor]').count(), 0)
})

test('each agent group folds from its header, stays folded after a reload, and opens while searching', async () => {
  await nav('session')
  const side = page.locator('aside[aria-label=Agents]')
  for (const [group, agent] of [['needs', 's-perm'], ['working', 's-work'], ['done', 's-done']]) {
    const head = side.locator(`[data-group=${group}] .side-group-head`)
    const row = side.locator(`[data-group=${group}] [data-agent=${agent}]`)
    await row.waitFor()
    await head.click()
    await row.waitFor({ state: 'detached' })
    await page.reload()
    await nav('session')
    await head.waitFor()
    assert.equal(await head.getAttribute('aria-expanded'), 'false')
    assert.equal(await row.count(), 0)
    const find = page.getByLabel('Find an agent')
    await page.getByRole('button', { name: 'Find agents' }).click()
    await until(`${group} to open while searching`, async () => {
      if ((await find.inputValue()) !== 'a') await find.fill('a')
      return (await head.count()) === 0 || (await head.getAttribute('aria-expanded')) === 'true'
    })
    await page.getByRole('button', { name: 'Find agents' }).click()
    await row.waitFor({ state: 'detached' })
    await head.click()
    await row.waitFor()
  }
})

test('a session terminal that loads late leaves the cursor in the agent search', async () => {
  await nav('board')
  const release = await t.holdReplies('/terminal')
  await nav('session')
  const search = page.getByLabel('Find an agent')
  await page.getByRole('button', { name: 'Find agents' }).click()
  await page.keyboard.type('a')
  await release()
  await page.getByTestId('terminal').locator('.xterm').waitFor()
  await page.keyboard.type('b')
  assert.equal(await search.inputValue(), 'ab')
  await page.getByRole('button', { name: 'Find agents' }).click()
  await nav('board')
  await nav('session')
  await until('the terminal to take the keys when nothing else has them', () => page.evaluate(() => !!document.activeElement?.closest('.xterm')))
})

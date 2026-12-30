import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'
import { launch, until } from './harness.mjs'

let page
let shot
let t
let tip
let approvals

before(async () => {
  t = await launch()
  ;({ page, shot } = t)
  tip = page.getByTestId('title-tip')
  approvals = page.locator('nav[aria-label=Dominus] [data-screen=approvals]')
})

after(async () => {
  await t?.close()
})

beforeEach(async () => {
  await t.escape()
  await page.mouse.move(700, 5)
  await tip.waitFor({ state: 'detached' })
})

test('hovering shows the title in the app’s own tip, and never the desktop’s', async () => {
  const title = await approvals.getAttribute('title')
  await approvals.hover()
  await tip.waitFor()
  assert.equal(await tip.innerText(), title)
  assert.equal(await approvals.getAttribute('title'), '')
  await shot('title-tip')
  await page.mouse.move(700, 5)
  await tip.waitFor({ state: 'detached' })
  assert.equal(await approvals.getAttribute('title'), title)
})

test('every tip waits for the pointer to stay, also right after another one', async () => {
  const timeToShow = async (el, text) => {
    const from = performance.now()
    await el.hover()
    await tip.filter({ hasText: text }).waitFor()
    return performance.now() - from
  }
  const first = await timeToShow(approvals, 'Approvals')
  const next = await timeToShow(page.locator('nav[aria-label=Dominus] [data-screen=tickets]'), 'Tickets')
  assert.ok(first >= 1500, `the first tip came after ${first} ms`)
  assert.ok(next >= 1500, `the next tip came after ${next} ms`)
})

test('a title that changes under the pointer changes the tip', async () => {
  const title = await approvals.getAttribute('title')
  await approvals.hover()
  await tip.waitFor()
  await approvals.evaluate(el => el.setAttribute('title', 'Approvals: 9 notes'))
  await tip.filter({ hasText: 'Approvals: 9 notes' }).waitFor()
  await page.mouse.move(700, 5)
  await tip.waitFor({ state: 'detached' })
  assert.equal(await approvals.getAttribute('title'), 'Approvals: 9 notes')
  await approvals.evaluate((el, was) => el.setAttribute('title', was), title)
})

test('a title that comes and goes under the pointer is still the app’s own', async () => {
  const title = await approvals.getAttribute('title')
  await approvals.evaluate(el => el.removeAttribute('title'))
  await approvals.hover()
  await approvals.evaluate(el => el.setAttribute('title', 'Now it has one'))
  await approvals.hover({ position: { x: 12, y: 12 } })
  await tip.filter({ hasText: 'Now it has one' }).waitFor()
  await approvals.evaluate(el => el.removeAttribute('title'))
  await tip.waitFor({ state: 'detached' })
  await approvals.evaluate(el => el.setAttribute('title', 'Back again'))
  await until('the title to be taken again', async () => (await approvals.getAttribute('title')) === '')
  await approvals.evaluate((el, was) => el.setAttribute('title', was), title)
})

test('the tip goes when what it names is gone, and a very long one stays on screen', async () => {
  await page.evaluate(() => {
    const el = document.createElement('button')
    el.id = 'short-lived'
    el.title = 'a long reason '.repeat(400)
    el.style.cssText = 'position: fixed; right: 4px; bottom: 4px; width: 40px; height: 40px; z-index: 99'
    document.body.append(el)
  })
  await page.locator('#short-lived').hover()
  await tip.waitFor()
  const inside = await tip.evaluate(el => {
    const r = el.getBoundingClientRect()
    return r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight
  })
  assert.ok(inside)
  await shot('title-tip-long')
  await page.evaluate(() => document.getElementById('short-lived').remove())
  await tip.waitFor({ state: 'detached' })
})

test('a key closes the tip until the pointer moves again, and a press closes it until the pointer leaves', async () => {
  await approvals.evaluate(el => el.addEventListener('click', e => e.stopImmediatePropagation(), { capture: true, once: true }))
  await approvals.hover()
  await tip.waitFor()
  await page.keyboard.press('Shift')
  await tip.waitFor({ state: 'detached' })
  await approvals.hover({ position: { x: 12, y: 12 } })
  await tip.waitFor()
  await page.mouse.down()
  await tip.waitFor({ state: 'detached' })
  await page.mouse.up()
  await approvals.hover({ position: { x: 20, y: 20 } })
  await page.locator('nav[aria-label=Dominus] [data-screen=tickets]').hover()
  await tip.filter({ hasText: 'Tickets' }).waitFor()
})

test('moving with the keyboard to something out of view scrolls it in and shows its tip, and scrolling away closes it', async () => {
  await page.evaluate(() => {
    const box = document.createElement('div')
    box.id = 'scroller'
    box.style.cssText = 'position: fixed; left: 400px; top: 300px; width: 200px; height: 100px; overflow: auto; z-index: 99'
    box.innerHTML = '<button>first</button><div style="height: 600px"></div><button title="Far down">last</button><div style="height: 600px"></div>'
    document.body.append(box)
    box.querySelector('button').focus()
  })
  await page.keyboard.press('Tab')
  await tip.filter({ hasText: 'Far down' }).waitFor()
  assert.equal(await page.locator('#scroller button').last().getAttribute('aria-description'), 'Far down')
  await page.locator('#scroller').evaluate(el => el.scrollTo(0, 0))
  await tip.waitFor({ state: 'detached' })
  await page.locator('#scroller').evaluate(el => el.remove())
})

test('a disabled button still says why, and Escape closes the tip', async () => {
  await approvals.evaluate(el => {
    el.disabled = true
  })
  await approvals.hover({ force: true })
  await tip.waitFor()
  await page.keyboard.press('Escape')
  await tip.waitFor({ state: 'detached' })
  await approvals.evaluate(el => {
    el.disabled = false
  })
})

test('the keyboard shows it too, above an open dialog', async () => {
  await page.keyboard.press('Control+n')
  const dialog = page.getByRole('dialog', { name: 'New agent' })
  await dialog.waitFor()
  const close = dialog.getByRole('button', { name: 'Close' })
  await close.hover()
  await tip.waitFor()
  assert.equal(await tip.innerText(), 'Close')
  assert.ok(await tip.evaluate(el => el.matches(':popover-open')))
  await page.mouse.move(700, 5)
  await tip.waitFor({ state: 'detached' })
  await close.focus()
  await page.keyboard.press('Tab')
  await page.keyboard.press('Shift+Tab')
  await tip.filter({ hasText: 'Close' }).waitFor()
  await shot('title-tip-dialog')
})

import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { launch, until } from './harness.mjs'

let t

before(async () => {
  t = await launch()
  await t.d.call('POST', '/v1/tickets/refresh')
  await until('the sprint board', async () => (await t.d.get('/v1/tickets')).body.tickets?.length > 0, 30_000)
})

after(async () => {
  await t?.close()
})

const BARS = [
  { screen: 'approvals', name: 'Approval views' },
  { screen: 'monitors', name: 'Monitor views', hasTerminal: true },
  { screen: 'logs', name: 'Logs views' },
  { screen: 'automations', name: 'Apps' },
  { screen: 'tickets', name: 'Tickets views' },
]

const picked = bar => bar.locator('[role=tab][aria-selected=true]')
const focused = () => t.page.evaluate(() => document.activeElement?.closest('[role=tab]')?.getAttribute('data-tab') ?? null)

const terminalFocused = () => until('the terminal to take the focus', () => t.page.evaluate(() => Boolean(document.activeElement?.closest('.xterm'))))

for (const { screen, name, hasTerminal } of BARS)
  test(`${name}: the arrow keys move, Enter opens, and focus stays on the open tab`, async () => {
    await t.nav(screen)
    const bar = t.page.getByRole('tablist', { name })
    await bar.waitFor()
    if (hasTerminal) await terminalFocused()
    const ids = await bar.getByRole('tab').evaluateAll(all => all.map(el => el.dataset.tab))
    const first = await picked(bar).getAttribute('data-tab')
    assert.equal(first, ids[0])
    assert.deepEqual(await bar.locator('[role=tab][tabindex="0"]').evaluateAll(all => all.map(el => el.dataset.tab)), [first])

    await picked(bar).focus()
    await t.page.keyboard.press('ArrowLeft')
    assert.equal(await focused(), ids.at(-1))
    await t.page.keyboard.press('Home')
    await t.page.keyboard.press('ArrowRight')
    assert.equal(await focused(), ids[1])
    assert.equal(await picked(bar).getAttribute('data-tab'), first)

    await t.page.keyboard.press('Enter')
    await bar.locator(`[data-tab="${ids[1]}"][aria-selected=true][tabindex="0"]`).waitFor()
    assert.equal(await focused(), ids[1])
  })

test('Session views: the arrow keys pass over a tab that is off', async () => {
  await t.nav('board')
  await t.page.getByRole('radio', { name: 'Lanes' }).click()
  await t.page.locator('section[aria-label="Needs you"] [data-agent=s-perm]').click()
  const bar = t.page.getByRole('tablist', { name: 'Session views' })
  await bar.locator('[data-tab=diagrams]:disabled').waitFor()
  await terminalFocused()
  await picked(bar).focus()
  assert.equal(await focused(), 'terminal')
  await t.page.keyboard.press('ArrowLeft')
  assert.equal(await focused(), 'changes')
  await t.page.keyboard.press('ArrowRight')
  assert.equal(await focused(), 'terminal')
  assert.equal(await picked(bar).getAttribute('data-tab'), 'terminal')
})

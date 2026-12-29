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

test('Hub: a session opens on its Terminal tab, with its changes one tab away', async () => {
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
    const session = panel.getByRole('tab', { name: 'Terminal' })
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
    await t.painted()
    await page.keyboard.press('Escape')
    await until('the compare menu to close', async () => (await panel.getByRole('menu').count()) === 0)
    assert.equal(await panel.count(), 1)

    await session.click()
    await panel.locator('.term').waitFor()
    await changes.click()
    await panel.getByRole('button', { name: 'Go to session' }).click()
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
  await panel.getByRole('region', { name: 'Chat' }).waitFor()
  assert.equal(await panel.getByRole('region', { name: 'Events' }).count(), 0)
  await shot('hub-panel-monitor')

  await panel.getByRole('button', { name: 'Show Events' }).click()
  await panel.getByRole('region', { name: 'Events' }).waitFor()
  await panel.getByRole('button', { name: 'Events only' }).click()
  await panel.getByRole('button', { name: 'Show Chat' }).click()
  await panel.getByRole('button', { name: 'Open in Monitors' }).click()
  await page.locator('[aria-label="Running monitors"] [data-monitor="s-mon:t1"][aria-current=page]').waitFor()
})

test('Hub: a pipeline is a plain row with a wheel, and its Run asks in the row for production', async () => {
  await nav('monitors')
  await page.getByRole('button', { name: 'Refresh' }).click()
  await t.view('Pipelines').click()
  await page.locator('[data-pipeline]').first().waitFor()
  await nav('hub')
  const row = page.locator('[data-widget=pipelines]').getByRole('listitem').filter({ hasText: 'v2.14.0' })
  await row.waitFor()
  assert.equal(await row.locator('.wheel').innerText(), '3/6')
  assert.equal(await row.locator('.hw-hit').count(), 0)
  await shot('hub-wheels')
  await row.getByRole('button', { name: 'Run' }).click()
  await row.getByRole('group', { name: 'Run on production?' }).waitFor()
  await shot('hub-pipeline-ask')
  await row.getByRole('button', { name: 'No' }).click()
  await row.getByRole('button', { name: 'Run' }).waitFor()
})

test('Hub: a click outside the panel closes it, and a click or a drag from inside leaves it open', async () => {
  await nav('hub')
  const panel = page.locator('.hub-peek')
  const row = page.getByRole('button', { name: 'Open login-bug' }).first()
  await row.click()
  await panel.getByTestId('terminal').filter({ hasText: 'attached to job-done' }).waitFor()

  await panel.getByRole('tab', { name: /^Changes/ }).focus()
  await page.keyboard.press('Enter')
  await until('the Changes tab', async () => (await panel.getByRole('tab', { name: /^Changes/ }).getAttribute('aria-selected')) === 'true')
  await panel.locator('.over-head h2').click()
  assert.equal(await panel.count(), 1, 'a click inside closed the panel')

  const box = await panel.boundingBox()
  const counts = await page.locator('.hub-counts').boundingBox()
  await page.mouse.move(box.x + 40, box.y + 20)
  await page.mouse.down()
  await page.mouse.move(counts.x + 5, counts.y + 5, { steps: 4 })
  await page.mouse.up()
  await t.painted()
  assert.equal(await panel.count(), 1, 'a drag that began inside closed the panel')

  await page.mouse.click(counts.x + 5, counts.y + 5)
  await panel.waitFor({ state: 'detached' })

  await row.click()
  await panel.waitFor()
  await page.locator('[data-widget=approvals] .hw-hit').first().click({ position: { x: 4, y: 4 } })
  const approval = page.locator('.hub-peek[data-peek=approval]')
  await approval.waitFor()
  await nav('hub')
  await approval.waitFor({ state: 'detached' })
})

test('Hub: the panel closes once its approval or note is settled, and stays while one still waits', async () => {
  const { d } = t
  await nav('hub')
  const panel = page.locator('.hub-peek')
  const open = (widget, name) => page.locator(`[data-widget=${widget}]`).getByRole('button', { name }).first().click()
  const actions = panel.getByRole('toolbar', { name: 'Actions' })
  const closed = () => panel.waitFor({ state: 'detached' })

  await open('approvals', /FAIL push/)
  await panel.getByTestId('proposal-title').filter({ hasText: 'FAIL push' }).waitFor()
  await d.call('PATCH', '/v1/settings', { 'approvals.requireViewed': false })
  await actions.getByRole('button', { name: 'Push', exact: true }).click()
  await panel.locator('.banner').filter({ hasText: 'This failed' }).waitFor()
  await d.call('DELETE', '/v1/settings/approvals.requireViewed')
  await actions.getByRole('button', { name: 'Dismiss' }).click()
  await closed()
  assert.equal((await d.get('/v1/proposals/1004-push-fail')).status, 404)

  await open('approvals', /Retry test:unit/)
  await actions.getByRole('button', { name: 'Reject' }).click()
  await closed()
  assert.equal((await d.get('/v1/proposals/1003-retry')).body.status, 'rejected')

  await open('approvals', /^Open .*[Rr]eply/)
  await actions.getByRole('button', { name: 'Post', exact: true }).click()
  await closed()
  assert.equal((await d.get('/v1/proposals/1002-reply-ci')).body.status, 'done')

  await open('notes', /PR #77 is green/)
  await panel.getByTestId('note-detail').waitFor()
  await actions.getByRole('button', { name: 'Dismiss' }).click()
  await closed()
  await shot('hub-panel-settled')
})

test('Hub: Monitors adds a monitor from its menu, for a PR or a pipeline', async () => {
  const { d } = t
  await d.call('POST', '/v1/prs/refresh?wait=true')
  await nav('hub')
  const list = page.locator('[data-widget=monitors]')
  const panel = page.locator('.hub-peek[data-peek=new-monitor]')
  const add = async () => {
    await list.getByRole('button', { name: 'Monitors options' }).click()
    await list.getByRole('menuitem', { name: 'Add a monitor' }).click()
  }
  const babysit = from => until('the babysitter', async () => w.calls('claude-calls').slice(from).find(c => c.args[0] === '--session-id'))

  await add()
  const pr = panel.locator('[data-pr="https://github.com/jd/dot-demo/pull/44"]')
  await pr.waitFor()
  assert.equal(await panel.locator('[data-pr="https://github.com/jd/gizmo/pull/77"]').count(), 0, 'a watched PR is offered again')
  await shot('hub-add-monitor')
  await pr.getByRole('checkbox').check()
  const form = panel.getByRole('complementary', { name: 'Add a monitor' })
  await form.waitFor()
  await shot('hub-add-monitor-picked')
  const first = w.calls('claude-calls').length
  await form.getByRole('button', { name: 'Add monitor' }).click()
  assert.match((await babysit(first)).args.at(-1), /dot-demo\/pull\/44/)
  await panel.waitFor({ state: 'detached' })

  await add()
  const second = w.calls('claude-calls').length
  await panel.getByLabel('Pipeline to watch').fill('github.com/jd/dot-demo@main')
  await panel.getByRole('button', { name: 'Add monitor' }).click()
  assert.match((await babysit(second)).args.at(-1), /pr-babysit github\.com\/jd\/dot-demo@main/)
  await panel.waitFor({ state: 'detached' })
})

test('Hub: Tickets creates a ticket from its menu, keeps what you typed, and stays on the Hub', async () => {
  const { d } = t
  await nav('hub')
  const list = page.locator('[data-widget=tickets]')
  const panel = page.locator('.hub-peek[data-peek=new-ticket]')
  const ask = panel.getByRole('textbox', { name: 'Describe the ticket' })
  const add = async () => {
    await list.getByRole('button', { name: 'Tickets options' }).click()
    await list.getByRole('menuitem', { name: 'Create ticket' }).click()
  }
  const drafts = async () => (await d.get('/v1/tickets/drafts')).body.drafts

  await add()
  assert.equal(await panel.getByRole('button', { name: 'Write draft' }).isDisabled(), true)
  await ask.fill('Limit exports per tenant')
  await shot('hub-create-ticket')
  await panel.getByRole('button', { name: 'Close' }).click()
  await panel.waitFor({ state: 'detached' })

  await add()
  assert.equal(await ask.inputValue(), 'Limit exports per tenant')
  const before = (await drafts()).length
  await panel.getByRole('button', { name: 'Write draft' }).click()
  await panel.waitFor({ state: 'detached' })
  await list.waitFor()
  const now = await drafts()
  assert.equal(now.length, before + 1)
  assert.ok(now.some(x => x.ask === 'Limit exports per tenant'))

  await add()
  assert.equal(await ask.inputValue(), '')
})

test('Hub: Go to session on the Terminal widget opens the session it shows, not the monitor left open in Sessions', async () => {
  await nav('session')
  await page.locator('aside[aria-label=Agents] [data-group=monitors] .side-group-head').click()
  await page.locator('aside[aria-label=Agents] [data-monitor="s-mon:t1"]').click()
  const monitor = page.locator('section[aria-label=Monitor]')
  await monitor.waitFor()
  await nav('hub')
  await page.getByRole('button', { name: 'Edit layout' }).click()
  await page.getByRole('button', { name: 'Add a widget' }).click()
  await page.getByRole('button', { name: 'Add Terminal', exact: true }).click()
  await page.getByRole('button', { name: 'Done', exact: true }).click()
  const widget = page.locator('[data-widget=terminal]')
  await widget.getByRole('button', { name: 'Open flaky-test' }).waitFor()
  await widget.getByRole('button', { name: / options$/ }).click()
  await page.getByRole('menuitem', { name: 'Go to session' }).click()
  await page.getByTestId('session-title').filter({ hasText: 'flaky-test' }).waitFor()
  assert.equal(await monitor.count(), 0)
})

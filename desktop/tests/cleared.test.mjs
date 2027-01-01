import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { chatIn, linesOf, reply, transcriptIn } from '../../tests/e2e/chat-world.mjs'
import { pullUrl, REPO_NAME } from '../../tests/fixtures/names.ts'
import { PNG, launch, showWindow, until } from './harness.mjs'

const MAIN_FIRST_MS = 600
let t
const chat = (page = t.page) => page.getByTestId('chat')
const box = () => chat().getByRole('textbox', { name: /^Message/ })
const row = id => t.page.locator(`aside[aria-label=Agents] [data-agent=${id}]`)
const open = async id => {
  await t.nav('session')
  await row(id).click()
  await t.page.getByTestId('session-title').waitFor()
}
const sessionFile = id => join(t.w.box.claude, 'sessions', `${id}.json`)
const clearsTo = (test0, id, next, said) => {
  const was = readFileSync(sessionFile(id), 'utf8')
  const { cwd } = JSON.parse(was)
  test0.after(async () => {
    writeFileSync(sessionFile(id), was)
    await t.page.keyboard.press('Escape')
    await t.nav('session')
    await row(id).waitFor()
  })
  return async () => {
    if (said) writeFileSync(transcriptIn(t.w, next, cwd.split('/').at(-1)), linesOf([reply(said)]))
    writeFileSync(sessionFile(id), JSON.stringify({ ...JSON.parse(was), sessionId: next }))
    await until(`the agent as ${next}`, async () => (await t.d.get('/v1/snapshot')).body.agents.some(a => a.id === next))
  }
}

const OPENED = {
  id: 'h1',
  kind: 'open',
  outcome: 'done',
  by: 'user',
  proposedAt: Date.now() - 60_000,
  settledAt: Date.now() - 60_000,
  title: 'Open a PR',
  url: pullUrl(77),
  agentId: 's-done',
  work: { repo: REPO_NAME, forge: 'github', mr: { ref: '#77', title: 'Retry the sync', url: pullUrl(77) }, ticket: '', branch: 'retry', base: 'main', worktree: '', agent: 'login-bug' },
}

function prepare(w) {
  w.box.settings({ 'general.agentView': 'chat' })
  const state = join(w.env.XDG_STATE_HOME, 'agent-hub')
  mkdirSync(state, { recursive: true })
  writeFileSync(join(state, 'approval-history.json'), JSON.stringify({ v: 1, approvals: [OPENED] }))
  const panes = join(w.box.env.XDG_CACHE_HOME, 'claude-diagram-pane', 'panes')
  const { diagrams } = JSON.parse(readFileSync(join(panes, 'job-job-done.json'), 'utf8'))
  for (const job of ['job-perm', 'job-work']) writeFileSync(join(panes, `job-${job}.json`), JSON.stringify({ diagrams: diagrams.map(d => ({ ...d, title: `Flow of ${job}` })) }))
}

before(async () => {
  t = await launch({ prepare })
  t.page.setDefaultTimeout(10_000)
  chatIn(t.w, { id: 's-done', job: 'job-done', folder: 'api', entries: [reply('Before it was cleared.')] })
})
after(async () => {
  await t?.close()
})

test('what you type and attach right after /clear stays in the box, which goes on with the agent', async t0 => {
  const clear = clearsTo(t0, 's-done', 's-typed', 'Cleared while typing.')
  await open('s-done')
  await chat().getByText('Before it was cleared.', { exact: true }).waitFor()
  await chat().getByLabel('Images to attach').setInputFiles({ name: 'broken.png', mimeType: 'image/png', buffer: Buffer.from(PNG, 'base64') })
  const thumb = chat().getByRole('button', { name: /^Open Image/ })
  await thumb.waitFor()
  await box().fill('Now fix the lo')
  await clear()
  await chat().getByText('Cleared while typing.', { exact: true }).waitFor()
  assert.equal(await box().inputValue(), 'Now fix the lo')
  await t.page.keyboard.type('gin page')
  assert.equal(await box().inputValue(), 'Now fix the login page')
  await until('the picture itself', () => thumb.locator('img').evaluate(el => el.complete && el.naturalWidth > 0))
})

test('an agent cleared while you were on another page is still the running one when you come back', async t0 => {
  const clear = clearsTo(t0, 's-done', 's-away', 'Cleared while away.')
  await open('s-done')
  await chat().waitFor()
  await t.nav('todo')
  await clear()
  await t.nav('session')
  await chat().getByText('Cleared while away.', { exact: true }).waitFor()
  await t.page.locator('aside[aria-label=Agents] [data-agent=s-away][aria-current=page]').waitFor()
})

test('a session from before a /clear that you open from Past shows as past, also when you come back to it', async t0 => {
  const earlier = clearsTo(t0, 's-done', 's-past')
  const later = clearsTo(t0, 's-done', 's-later', 'Cleared once more.')
  await open('s-done')
  await chat().waitFor()
  await earlier()
  await later()
  await chat().getByText('Cleared once more.', { exact: true }).waitFor()
  const past = t.page.getByRole('region', { name: 'Past session' })
  await t.page.locator('aside[aria-label=Agents]').getByRole('button', { name: /^Past/ }).click()
  await t.page.locator('[data-past=s-past]').click()
  await past.getByText('Done: it retries twice.').waitFor()
  await t.nav('todo')
  await t.nav('session')
  await past.getByText('Done: it retries twice.').waitFor()
})

test('a shell open beside an agent goes on through its /clear, and so does the tab', async t0 => {
  const clear = clearsTo(t0, 's-done', 's-shell', 'Cleared beside a shell.')
  await open('s-done')
  await t.page.getByRole('tab', { name: 'Shell' }).click()
  const shell = t.page.getByTestId('terminal')
  await shell.click()
  await t.page.keyboard.type('echo started-$((40 + 2))\n')
  await until('the shell to answer', async () => /started-42/.test(await shell.innerText()))
  await clear()
  await t.page.locator('aside[aria-label=Agents] [data-agent=s-shell][aria-current=page]').waitFor()
  await t.settled()
  assert.equal(await t.page.getByRole('tab', { name: 'Shell' }).getAttribute('aria-selected'), 'true')
  assert.match(await shell.innerText(), /started-42/)
})

test('the Hub goes on with an agent through its /clear, in its panel and in a Terminal widget', async t0 => {
  const clear = clearsTo(t0, 's-work', 's-hub', 'Cleared on the Hub.')
  await t.nav('hub')
  await t.page.getByRole('button', { name: 'Edit layout' }).click()
  await t.page.getByRole('button', { name: 'Add a widget' }).click()
  await t.page.getByRole('button', { name: 'Add Terminal', exact: true }).click()
  await t.page.getByRole('button', { name: 'Done', exact: true }).click()
  const widget = t.page.locator('[data-widget=terminal]')
  const choices = () => widget.getByRole('button', { name: / options$/ }).click()
  await choices()
  await t.page.getByRole('menuitemradio', { name: 'parser' }).click()
  await widget.getByRole('button', { name: 'Open parser' }).waitFor()
  await t.page.getByRole('button', { name: 'Open parser' }).first().click()
  const panel = t.page.locator('.hub-peek')
  await chat(panel).waitFor()
  await clear()
  await panel.getByText('Cleared on the Hub.', { exact: true }).waitFor()
  await panel.getByRole('button', { name: 'Close', exact: true }).click()
  await panel.waitFor({ state: 'detached' })
  await widget.getByText('Cleared on the Hub.').waitFor()
  await choices()
  assert.equal(await t.page.getByRole('menuitemradio', { name: 'parser' }).getAttribute('aria-checked'), 'true')
})

test('Changes in the Hub’s panel, and the agent’s own terminal in its chat, stay open through a /clear', async t0 => {
  const clearWork = clearsTo(t0, 's-work', 's-panel')
  const clearDone = clearsTo(t0, 's-done', 's-inner')
  await t.nav('hub')
  await t.page.getByRole('button', { name: 'Open parser' }).first().click()
  const changes = t.page.locator('.hub-peek').getByRole('tab', { name: /^Changes/ })
  await changes.click()
  await clearWork()
  await t.settled()
  await t.painted()
  assert.equal(await changes.getAttribute('aria-selected'), 'true')
  await t.page.keyboard.press('Escape')
  await open('s-done')
  chatIn(t.w, { id: 's-done', job: 'job-done', folder: 'api', entries: [reply('What next?')], typed: 'half a tho' })
  await box().fill('Carry on')
  await box().press('Enter')
  await chat().getByText(/^Not sent\. There is unsent text/).waitFor()
  await chat().getByRole('button', { name: 'Open terminal' }).click()
  await t.page.getByTestId('terminal').waitFor()
  await clearDone()
  await t.page.locator('aside[aria-label=Agents] [data-agent=s-inner][aria-current=page]').waitFor()
  await t.settled()
  await t.painted()
  assert.equal(await t.page.getByRole('button', { name: 'Back to chat' }).count(), 1)
})

test('a settled approval leads to the agent that asked for it, also after its /clear', async t0 => {
  const clear = clearsTo(t0, 's-done', 's-asked', 'Cleared after it asked.')
  await t.nav('approvals')
  await t.page.getByRole('tablist', { name: 'Approval views' }).getByRole('tab', { name: /^History/ }).click()
  const timeline = t.page.getByTestId('approval-timeline')
  await timeline.getByText('Retry the sync').first().waitFor()
  await clear()
  await t.more(/^Go to session/, timeline)
  await chat().getByText('Cleared after it asked.', { exact: true }).waitFor()
})

test('a todo is filed in the folder of the agent you were on, also after its /clear', async t0 => {
  const clear = clearsTo(t0, 's-work', 's-todo', 'Cleared before the todo.')
  await open('s-work')
  await t.nav('todo')
  await clear()
  await t.app.evaluate(({ ipcMain }) => {
    const handlers = ipcMain._invokeHandlers
    const real = handlers.get('api:call')
    handlers.set('api:call', async (e, method, path, body, ...rest) => {
      if (method !== 'POST' || !path.startsWith('/v1/todos/file')) return real(e, method, path, body, ...rest)
      globalThis.filedIn = body.folder
      handlers.set('api:call', real)
      return { status: 200, type: 'application/json', body: { isOk: true, message: '' } }
    })
  })
  await t.page.getByLabel('Describe a todo').fill('Tidy the parser')
  await t.page.getByLabel('Describe a todo').press('Enter')
  const folder = await until('the folder it is filed in', () => t.app.evaluate(() => globalThis.filedIn))
  assert.equal(folder, join(t.w.root, 'projects', 'web'))
})

test('the diagram on screen stays the one on screen through a /clear of its agent', async t0 => {
  const clear = clearsTo(t0, 's-work', 's-drawn', 'Cleared beside a diagram.')
  await t.nav('diagrams')
  await t.page.locator('aside[aria-label=Diagrams]').getByText('Flow of job-work').click()
  const shown = t.page.locator('section.dia')
  await shown.and(t.page.getByRole('region', { name: 'Flow of job-work' })).waitFor()
  await clear()
  await t.page.locator('aside[aria-label=Diagrams] [data-session=s-drawn]').waitFor()
  await t.settled()
  assert.equal(await shown.getAttribute('aria-label'), 'Flow of job-work')
})

test('an agent picked among the running monitors stays picked through its /clear', async t0 => {
  const clear = clearsTo(t0, 's-done', 's-member', 'Cleared beside its monitor.')
  await t.nav('monitors')
  await t.view('Running').click()
  const list = t.page.getByRole('region', { name: 'Running monitors' })
  await list.locator('[data-member=s-done]').click()
  const pane = t.page.locator('.run-pane-head')
  await pane.getByText('login-bug').waitFor()
  await clear()
  await list.locator('[data-member=s-member]').waitFor()
  await pane.getByText('login-bug').waitFor()
  assert.equal(await list.locator('[data-member=s-member]').getAttribute('aria-current'), 'page')
})

test('a window of an agent that nobody looks at is still found after a /clear, so no second one opens', async t0 => {
  const clear = clearsTo(t0, 's-done', 's-unseen', 'Cleared unseen.')
  const popOut = id => t.page.evaluate(agentId => window.dominus.win.popOut({ kind: 'agent', id: agentId, tab: 'chat' }), id)
  const pops = () => t.app.windows().filter(p => p.url().includes('#pop/'))
  await popOut('s-done')
  const pop = await until('the pop-out', () => pops().find(p => p.url().endsWith('#pop/agent/s-done/chat')))
  await chat(pop).waitFor()
  await showWindow(pop, false)
  await clear()
  await t.settled()
  await until('the window to go by the new id', async () => (await t.page.evaluate(() => window.dominus.win.list())).some(w => w.address?.id === 's-unseen'))
  await popOut('s-unseen')
  await t.painted()
  const n = pops().length
  await t.page.evaluate(async () => {
    for (const w of await window.dominus.win.list()) if (w.address) window.dominus.win.closePopout(w.id)
  })
  await until('the pop-outs to close', () => pops().length === 0)
  assert.equal(n, 1)
})

test('a terminal in its own window stays there through a /clear', async t0 => {
  assert.equal((await t.d.call('PATCH', '/v1/settings', { 'general.agentView': 'terminal' })).status, 200)
  const clear = clearsTo(t0, 's-work', 's-popped', 'Cleared in its own window.')
  await open('s-work')
  await t.page.getByTestId('terminal').waitFor()
  await t.page.evaluate(() => window.dominus.win.popOut({ kind: 'agent', id: 's-work', tab: 'terminal' }))
  const pop = await until('the pop-out', () => t.app.windows().find(p => p.url().endsWith('#pop/agent/s-work/terminal')))
  await pop.getByTestId('terminal').waitFor()
  await t.page.getByTestId('elsewhere').waitFor()
  await t.app.evaluate(({ BrowserWindow }, ms) => {
    const { webContents } = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('#pop/'))
    const send = webContents.send.bind(webContents)
    webContents.send = (...args) => void setTimeout(() => !webContents.isDestroyed() && send(...args), ms)
  }, MAIN_FIRST_MS)
  await clear()
  await until('the main window to hear of it first', () => t.page.locator('aside[aria-label=Agents] [data-agent=s-popped][aria-current=page]').isVisible())
  await until('the pop-out’s new address', () => pop.url().endsWith('#pop/agent/s-popped/terminal'))
  await until('one window to hold it', () => t.page.evaluate(() => window.dominus.terminals.holders().then(l => l.some(h => h.agentId === 's-popped') && !l.some(h => h.agentId === 's-work'))))
  await pop.getByTestId('terminal').waitFor()
  await t.page.getByTestId('elsewhere').getByText('This terminal is open in its own window.').waitFor()
  await pop.close()
})

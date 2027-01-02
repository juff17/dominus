import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { QUESTIONS, chatIn, reply, said, uses } from '../../tests/e2e/chat-world.mjs'
import { PNG, clickToClose, commentSource, draftWriter, launch, until } from './harness.mjs'

let t
let main

before(async () => {
  t = await launch({
    prepare: w => {
      chatIn(w, { id: 's-work', job: 'job-work', folder: 'web', entries: [reply('What next?')] })
      chatIn(w, { id: 's-done', job: 'job-done', folder: 'api', status: 'waiting', entries: [said('Fix it'), uses('ask', 'AskUserQuestion', { questions: QUESTIONS })], asked: 'ask', questions: QUESTIONS })
    },
  })
  await t.d.call('PATCH', '/v1/settings', { 'general.agentView': 'chat' })
  main = t.page
  main.setDefaultTimeout(10_000)
})
after(async () => {
  await t?.close()
})

const pops = () => t.app.windows().filter(p => p.url().includes('#pop/'))
const closed = () => until('the pop-outs to close', () => pops().length === 0)
async function popAt(address, hash) {
  await main.evaluate(a => window.dominus.win.popOut(a), address)
  const page = await until(`the window at ${hash}`, () => pops().find(p => p.url().endsWith(`#pop/${hash}`)))
  await page.getByTestId('pop-title').waitFor()
  return page
}
const painted = pop => pop.evaluate(() => new Promise(done => requestAnimationFrame(() => setTimeout(done))))
const back = pop => pop.getByRole('button', { name: 'Bring it back to the main window' })
const closeAll = () => main.evaluate(async () => {
  for (const w of await window.dominus.win.list()) if (w.address) window.dominus.win.closePopout(w.id)
})
const question = pop => pop.getByRole('alertdialog')
const leave = pop => clickToClose(question(pop).getByRole('button', { name: 'Leave' }))
const byDesktop = hash => t.app.evaluate(({ BrowserWindow }, end) => void BrowserWindow.getAllWindows().find(w => w.webContents.getURL().endsWith(end)).close(), hash)
const stay = async pop => {
  await question(pop).getByRole('button', { name: 'Cancel' }).click()
  await question(pop).waitFor({ state: 'detached' })
}

test('bringing Tickets back with an edited draft asks first, and No keeps the window and the edit', async () => {
  await t.d.call('POST', '/v1/tickets/refresh?wait=true')
  const { id } = (await t.d.call('POST', '/v1/tickets/drafts', { ask: 'Ask in the window too' })).body
  await (await draftWriter(t.w, t.d, id))(0, '[api] Ask in the window too', 'First words')
  const pop = await popAt({ kind: 'page', page: 'tickets' }, 'page/tickets')
  await pop.getByRole('tab', { name: /Drafts/ }).click()
  await pop.locator(`[data-draft="${id}"]`).click()
  const card = pop.getByRole('dialog', { name: /Ticket draft/ })
  await card.getByRole('radio', { name: 'Markdown' }).click()
  const source = card.getByLabel('Ticket markdown')
  await source.fill('My own words')
  await painted(pop)
  await main.evaluate(() => window.dominus.win.list().then(l => window.dominus.win.closePopout(l.find(w => w.address)?.id)))
  await question(pop).getByText('Leave without saving your edit?').waitFor()
  await question(pop).getByRole('button', { name: 'Cancel' }).click()
  await question(pop).waitFor({ state: 'detached' })
  assert.equal(await source.inputValue(), 'My own words')
  await back(pop).dispatchEvent('click')
  await question(pop).getByText('Leave without saving your edit?').waitFor()
  await leave(pop)
  await closed()
  await main.getByRole('dialog', { name: /Ticket draft/ }).waitFor()
  await t.escape()
})

test('a pop-out with a message not sent asks before it goes, and one with nothing typed just closes', async () => {
  const pop = await popAt({ kind: 'agent', id: 's-work', tab: 'chat' }, 'agent/s-work/chat')
  const box = pop.getByRole('textbox', { name: /^Message/ })
  await box.fill('half a thou')
  await pop.getByRole('button', { name: 'Close', exact: true }).click()
  await question(pop).getByText('Leave without sending your message?').waitFor()
  await question(pop).getByRole('button', { name: 'Cancel' }).click()
  assert.equal(await box.inputValue(), 'half a thou')
  await closeAll()
  await question(pop).getByText('Leave without sending your message?').waitFor()
  await pop.keyboard.press('Escape')
  await question(pop).waitFor({ state: 'detached' })
  await box.fill('')
  await pop.getByLabel('Images to attach').setInputFiles({ name: 'broken.png', mimeType: 'image/png', buffer: Buffer.from(PNG, 'base64') })
  await pop.getByRole('button', { name: /^Remove Image/ }).waitFor()
  await back(pop).click()
  await question(pop).getByText('Leave without sending your message?').waitFor()
  await question(pop).getByRole('button', { name: 'Cancel' }).click()
  await pop.getByRole('button', { name: /^Remove Image/ }).click()
  await clickToClose(back(pop))
  await closed()
})

test('quitting never waits for a question', async () => {
  const s = await launch({ prepare: w => w.box.settings({ 'general.agentView': 'chat' }) })
  const exited = new Promise(done => s.app.process().once('exit', done))
  await s.page.evaluate(() => window.dominus.win.popOut({ kind: 'agent', id: 's-work', tab: 'chat' }))
  const pop = await until('the pop-out', () => s.app.windows().find(p => p.url().includes('#pop/')))
  await pop.getByRole('textbox', { name: /^Message/ }).fill('half a thou')
  await s.app.evaluate(({ app }) => void setImmediate(() => app.quit())).catch(() => {})
  await exited
  await s.close()
})

test('answers you picked and typed are there after a look at Changes, the shell or another agent', async () => {
  const chat = main.getByTestId('chat')
  const open = async id => {
    await t.nav('board')
    await main.locator(`main [data-agent=${id}]`).first().click()
    await chat.waitFor()
  }
  const tab = name => main.getByRole('tablist', { name: 'Session views' }).getByRole('tab', { name })
  const answer = chat.getByRole('textbox', { name: 'Your answer' })
  await open('s-done')
  await chat.getByText('Something else').click()
  await answer.fill('Use a real clock')
  await answer.press('Enter')
  await chat.getByText('2 of 2').waitFor()
  await chat.getByRole('checkbox', { name: /^Login/ }).check()
  const isKept = async away => {
    await away()
    await chat.getByRole('form', { name: 'Question' }).waitFor({ state: 'hidden' })
    await open('s-done')
    await tab('Chat').click()
    await chat.getByText('2 of 2').waitFor()
    assert.equal(await chat.getByRole('checkbox', { name: /^Login/ }).isChecked(), true)
  }
  await isKept(() => tab(/^Changes/).click())
  await isKept(() => tab('Shell').click())
  await isKept(() => open('s-work'))
  await chat.getByRole('button', { name: 'Back' }).click()
  assert.equal(await answer.inputValue(), 'Use a real clock')
})

test('an edited reply and picked answers in a window of their own ask before it goes', async () => {
  const approvals = await popAt({ kind: 'page', page: 'approvals' }, 'page/approvals')
  await approvals.locator('[data-proposal="1002-reply-ci"]').click()
  const body = await commentSource(approvals)
  await body.fill('My own words')
  await back(approvals).click()
  await question(approvals).getByText('Leave without sending your edit?').waitFor()
  await stay(approvals)
  assert.equal(await body.inputValue(), 'My own words')
  await closeAll()
  await question(approvals).getByText('Leave without sending your edit?').waitFor()
  await leave(approvals)
  await closed()

  const agent = await popAt({ kind: 'agent', id: 's-done', tab: 'chat' }, 'agent/s-done/chat')
  await agent.getByText('Something else').click()
  await agent.getByRole('textbox', { name: 'Your answer' }).fill('Use a real clock')
  await back(agent).click()
  await question(agent).getByText('Leave without sending your answers?').waitFor()
  await stay(agent)
  await agent.getByRole('textbox', { name: 'Your answer' }).fill('')
  await clickToClose(back(agent))
  await closed()
})

test('a window closed by the desktop asks too, one with nothing typed just closes, and so does the main window', async () => {
  await main.reload()
  await main.getByTestId('connection').filter({ hasText: 'live' }).waitFor()
  const pop = await popAt({ kind: 'agent', id: 's-work', tab: 'chat' }, 'agent/s-work/chat')
  const box = page => page.getByRole('textbox', { name: /^Message/ })
  await box(pop).fill('half a thou')
  await painted(pop)
  await byDesktop('#pop/agent/s-work/chat')
  await question(pop).getByText('Leave without sending your message?').waitFor()
  await stay(pop)
  assert.equal(await box(pop).inputValue(), 'half a thou')
  await byDesktop('#pop/agent/s-work/chat')
  await question(pop).waitFor()
  await leave(pop)
  await closed()
  await popAt({ kind: 'agent', id: 's-work', tab: 'chat' }, 'agent/s-work/chat')
  await byDesktop('#pop/agent/s-work/chat')
  await closed()

  await t.nav('board')
  await main.locator('main [data-agent=s-work]').first().click()
  await box(main).fill('half a message')
  await painted(main)
  await t.app.evaluate(({ BrowserWindow }) => void BrowserWindow.getAllWindows()[0].close())
  assert.equal(await t.answer(false), 'Leave without sending your message?')
  await main.getByRole('button', { name: 'Close', exact: true }).last().click()
  assert.equal(await t.answer(false), 'Leave without sending your message?')
  assert.equal(await box(main).inputValue(), 'half a message')
})

test('Restart Dominus and Update ask first, also for another window', async () => {
  await t.app.evaluate(({ BrowserWindow, ipcMain }) => {
    globalThis.ended = []
    for (const what of ['app:restart', 'app:update']) ipcMain._invokeHandlers.set(what, () => (globalThis.ended.push(what), 0))
    BrowserWindow.getAllWindows()[0].webContents.send('app:notices', { update: null, warning: { kind: 'skew', why: 'newCode', app: '1.0.0', daemon: '1.0.0' } })
  })
  const ended = () => t.app.evaluate(() => globalThis.ended)
  const restart = main.getByRole('button', { name: 'Restart Dominus' })
  await restart.click()
  assert.equal(await t.answer(false), 'Restart without sending your message?')
  assert.deepEqual(await ended(), [])
  await main.getByRole('textbox', { name: /^Message/ }).fill('')
  const pop = await popAt({ kind: 'agent', id: 's-work', tab: 'chat' }, 'agent/s-work/chat')
  await pop.getByRole('textbox', { name: /^Message/ }).fill('half a thou')
  await painted(pop)
  await restart.click()
  assert.match(await t.answer(false), /^Another window has something you haven’t sent/)
  assert.deepEqual(await ended(), [])
  await pop.getByRole('textbox', { name: /^Message/ }).fill('')
  await painted(pop)
  await restart.click()
  await until('the restart', async () => (await ended()).includes('app:restart'))
  await clickToClose(back(pop))
  await closed()
  await main.getByRole('textbox', { name: /^Message/ }).fill('half again')
  await t.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('app:notices', { update: { version: '9.9.9', isInstalling: false }, warning: null }))
  await main.getByTestId('update').getByRole('button', { name: 'Update', exact: true }).click()
  assert.equal(await t.answer(), 'Update without sending your message?')
  await until('the update', async () => (await ended()).includes('app:update'))
  await main.getByRole('textbox', { name: /^Message/ }).fill('')
})

test('nothing is asked about answers to an earlier question, or an edit taken back', async () => {
  const agent = await popAt({ kind: 'agent', id: 's-done', tab: 'chat' }, 'agent/s-done/chat')
  await agent.getByText('Something else').click()
  await agent.getByRole('textbox', { name: 'Your answer' }).fill('Use a real clock')
  await back(agent).click()
  await question(agent).getByText('Leave without sending your answers?').waitFor()
  await stay(agent)
  chatIn(t.w, { id: 's-done', job: 'job-done', folder: 'api', status: 'waiting', entries: [said('Fix it'), uses('run', 'Bash', { command: 'npm test' })], asked: 'run' })
  await agent.getByRole('form', { name: 'Question' }).waitFor({ state: 'detached' })
  await until('the permission', async () => (await t.d.get('/v1/snapshot')).body.agents.find(a => a.id === 's-done').need === 'permission')
  await painted(agent)
  await clickToClose(back(agent))
  await closed()

  const approvals = await popAt({ kind: 'page', page: 'approvals' }, 'page/approvals')
  await approvals.locator('[data-proposal="1002-reply-ci"]').click()
  const body = await commentSource(approvals)
  const was = await body.inputValue()
  await body.fill(`${was}!`)
  await painted(approvals)
  await back(approvals).click()
  await question(approvals).getByText('Leave without sending your edit?').waitFor()
  await stay(approvals)
  await body.fill(was)
  await painted(approvals)
  await clickToClose(back(approvals))
  await closed()
})

test('a message on its way counts as not sent until it is answered', async () => {
  const pop = await popAt({ kind: 'agent', id: 's-work', tab: 'chat' }, 'agent/s-work/chat')
  const box = pop.getByRole('textbox', { name: /^Message/ })
  const release = await t.holdReplies('/v1/agents/s-work/chat', 'POST')
  await box.fill('Carry on')
  await box.press('Enter')
  await release.isHeld()
  assert.equal(await box.inputValue(), '')
  await painted(pop)
  await back(pop).click()
  await question(pop).getByText('Leave without sending your message?').waitFor()
  await stay(pop)
  await release()
  await until('nothing left to ask about', async () => {
    await back(pop).click().catch(() => {})
    if (pop.isClosed() || !(await question(pop).count())) return true
    await stay(pop)
    return false
  })
  await closed()
})

test('the app’s keys leave out Close and Reload, and keep the ones for text, zoom and the developer tools', async () => {
  const roles = await t.app.evaluate(({ Menu }) => Menu.getApplicationMenu().items.flatMap(i => i.submenu?.items ?? []).flatMap(i => i.role ?? []))
  for (const gone of ['close', 'reload', 'forcereload']) assert.ok(!roles.includes(gone), gone)
  for (const kept of ['undo', 'redo', 'cut', 'copy', 'paste', 'selectall', 'resetzoom', 'zoomin', 'zoomout', 'toggledevtools', 'togglefullscreen', 'minimize', 'quit']) assert.ok(roles.includes(kept), kept)
})

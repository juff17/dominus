import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, beforeEach, test } from 'node:test'
import { PNG, draftWriter, launch, until } from './harness.mjs'

let t
let d
let w
let page
let nav

before(async () => {
  t = await launch()
  ;({ d, w, page, nav } = t)
})

after(async () => {
  await t?.close()
})

beforeEach(async () => {
  await t.escape()
})

async function holdCalls(app, verb, ending) {
  await app.evaluate(({ ipcMain }, [only, end]) => {
    const handlers = ipcMain._invokeHandlers
    const real = handlers.get('api:call')
    const held = new Promise(done => void (globalThis.letCalls = done))
    globalThis.heldCalls = 0
    handlers.set('api:call', async (e, method, path, ...rest) => {
      if (method === only && path.split('?')[0].endsWith(end)) {
        globalThis.heldCalls++
        await held
      }
      return real(e, method, path, ...rest)
    })
  }, [verb, ending])
  return Object.assign(() => app.evaluate(() => globalThis.letCalls()), { isHeld: () => until('a call to be held', () => app.evaluate(() => globalThis.heldCalls > 0)) })
}

const newAgent = () => page.getByRole('dialog', { name: 'New agent' })
const task = () => newAgent().getByRole('textbox', { name: 'Task' })

test('New agent: the folder it showed comes back with the words, also when another agent started elsewhere meanwhile', async () => {
  const folder = newAgent().getByRole('combobox', { name: 'Folder' })
  const open = async () => {
    await page.keyboard.press('Control+n')
    await until('a folder', async () => (await folder.inputValue()) !== '')
  }
  await nav('board')
  await open()
  const shown = await folder.inputValue()
  const other = await newAgent().locator('.agent-recent button[aria-pressed=false]').first().getAttribute('title')
  await task().fill('Fix it where I was')
  await page.keyboard.press('Escape')
  await newAgent().waitFor({ state: 'detached' })
  await d.call('POST', '/v1/agents?wait=true', { folder: other, prompt: 'bump the api version' })
  await until('the other folder first', async () => (await d.get('/v1/folders?limit=8')).body.folders[0].path === other)
  await t.settled()
  await open()
  assert.deepEqual([await task().inputValue(), await folder.inputValue()], ['Fix it where I was', shown])
  await newAgent().getByRole('button', { name: 'Cancel', exact: true }).click()
  await open()
  assert.notEqual(await folder.inputValue(), shown)
  await page.keyboard.press('Escape')
})

test('Todo: what you typed is filed in the folder you typed it in, also after a look at another agent', async () => {
  const quick = page.getByLabel('Describe a todo')
  const at = async id => {
    await nav('session')
    await page.locator(`aside[aria-label=Agents] [data-agent=${id}]`).click()
    await page.getByTestId('session-title').waitFor()
    await nav('todo')
  }
  const cwd = async id => (await d.get('/v1/snapshot')).body.agents.find(a => a.id === id).cwd
  await at('s-work')
  await quick.fill('Tidy the parser')
  await at('s-done')
  assert.equal(await quick.inputValue(), 'Tidy the parser')
  await t.app.evaluate(({ ipcMain }) => {
    const handlers = ipcMain._invokeHandlers
    const real = handlers.get('api:call')
    globalThis.filedIn = []
    handlers.set('api:call', async (e, method, path, body, ...rest) => {
      if (method !== 'POST' || !path.startsWith('/v1/todos/file')) return real(e, method, path, body, ...rest)
      globalThis.filedIn.push(body.folder)
      if (globalThis.filedIn.length === 2) handlers.set('api:call', real)
      return { status: 200, type: 'application/json', body: { isOk: true, message: '' } }
    })
  })
  await quick.press('Enter')
  await until('an empty box', async () => (await quick.inputValue()) === '')
  await quick.fill('And the login')
  await quick.press('Enter')
  await until('an empty box', async () => (await quick.inputValue()) === '')
  assert.deepEqual(await t.app.evaluate(() => globalThis.filedIn), [await cwd('s-work'), await cwd('s-done')])
})

test('a form opened again while it is being sent can’t be sent a second time', async () => {
  const sentOnce = async ({ ending, open, box, words, button, busy }) => {
    await open()
    await box.fill(words)
    const release = await t.holdReplies(ending, 'POST')
    await button.click()
    await release.isHeld()
    await page.keyboard.press('Escape')
    await nav('hub')
    await open()
    assert.deepEqual([await box.inputValue(), await button.isDisabled(), await button.innerText()], [words, true, busy], ending)
    await release()
    await until(`the words of ${ending} to go`, async () => (await box.count()) === 0 || (await box.inputValue()) === '')
    await page.keyboard.press('Escape')
  }
  const dialog = name => page.getByRole('dialog', { name, exact: true })
  await sentOnce({
    ending: '/v1/agents?wait=true',
    open: () => page.keyboard.press('Control+n'),
    box: task(),
    words: 'sort the tests',
    button: newAgent().locator('footer .main, footer button').last(),
    busy: 'Starting…',
  })
  await sentOnce({
    ending: '/v1/tickets/drafts?wait=true',
    open: async () => {
      await nav('tickets')
      await page.getByRole('button', { name: 'Create ticket' }).first().click()
    },
    box: page.getByRole('textbox', { name: 'Describe the ticket' }),
    words: 'Only one ticket',
    button: dialog('Create ticket').locator('footer button').last(),
    busy: 'Writing…',
  })
  await sentOnce({
    ending: '/v1/todos/file?wait=true',
    open: () => nav('todo'),
    box: page.getByLabel('Describe a todo'),
    words: 'Only one todo',
    button: page.locator('.todo-add button[type=submit]'),
    busy: 'Filing…',
  })
  await sentOnce({
    ending: '/v1/todos',
    open: async () => {
      await nav('todo')
      await page.getByRole('button', { name: 'Add by hand' }).click()
    },
    box: dialog('Add a todo').getByLabel('Title'),
    words: 'Only one by hand',
    button: dialog('Add a todo').locator('footer button').last(),
    busy: 'Adding…',
  })
})

test('Settings: a Jira login saved after you left is no longer asked about', async () => {
  const s = await launch({
    prepare: x => {
      writeFileSync(x.env.DOMINUS_ENV_FILE, `JIRA_SITE=${x.env.JIRA_SITE}\nJIRA_EMAIL=me@example.com\n`)
      for (const key of ['JIRA_SITE', 'JIRA_EMAIL', 'JIRA_API_TOKEN', 'JIRA_TOKEN_KIND']) delete x.env[key]
    },
  })
  const asks = () =>
    s.app.evaluate(({ BrowserWindow }) => {
      let isHeld = false
      BrowserWindow.getAllWindows()[0].emit('close', { preventDefault: () => void (isHeld = true) })
      return isHeld
    })
  try {
    await s.nav('settings')
    await s.page.locator('[data-section=jira]').click()
    const email = s.page.getByLabel('Jira email')
    await until('the saved email', async () => (await email.inputValue()) === 'me@example.com')
    await email.fill('you@example.com')
    const release = await holdCalls(s.app, 'PUT', '/v1/jira')
    await s.page.getByRole('button', { name: 'Check and save' }).click()
    await s.page.getByRole('button', { name: 'Checking with Jira…' }).waitFor()
    await s.nav('board')
    await s.painted()
    assert.equal(await asks(), true)
    assert.equal(await s.answer(false), 'Leave without saving the Jira login?')
    await release()
    await s.toast().filter({ hasText: 'Saved the Jira login' }).waitFor()
    await s.painted()
    assert.equal(await asks(), false)
  } finally {
    await s.close()
  }
})

test('Tickets: Reply on another note asks before it takes the place of one you wrote, and a sent reply clears only its own words', async () => {
  const { id } = (await d.call('POST', '/v1/tickets/drafts', { ask: 'Limit the rows' })).body
  const write = await draftWriter(w, d, id)
  const draft = async () => (await d.get(`/v1/tickets/drafts/${id}`)).body
  await write(0, '[api] Limit the rows', 'First words')
  const noteThat = text => d.call('POST', `/v1/tickets/drafts/${id}/notes?wait=true`, { text })
  await noteThat('Say who asked')
  await noteThat('Say how many')
  await write(1, '[api] Limit the rows', 'Second words', { answering: (await draft()).notes.map(n => n.id), reply: 'Added.' })
  await nav('tickets')
  await page.getByRole('tab', { name: /Drafts/ }).click()
  await page.locator(`[data-draft="${id}"]`).click()
  const card = page.getByRole('dialog', { name: /Ticket draft/ })
  const thread = text => card.getByRole('article').filter({ hasText: text })
  const reply = text => thread(text).locator('button.quiet-link', { hasText: 'Reply' })
  const box = card.getByRole('textbox', { name: 'Reply to the agent' })
  await reply('Say who asked').click()
  await box.fill('The support team')
  await reply('Say how many').click()
  assert.equal(await t.answer(false), 'Leave without sending your reply?')
  assert.equal(await box.inputValue(), 'The support team')
  await reply('Say how many').click()
  await t.answer()
  await until('an empty reply', async () => (await box.inputValue()) === '')
  await box.fill('Make it 50')
  const release = await holdCalls(t.app, 'POST', '/notes')
  await box.press('Enter')
  await release.isHeld()
  assert.equal(await reply('Say who asked').isDisabled(), true)
  await box.fill('Make it 50, or 100')
  await release()
  await until('the reply', async () => (await draft()).notes.some(n => n.text === 'Make it 50'))
  await until('the other notes to take a reply again', () => reply('Say who asked').isEnabled())
  assert.equal(await box.inputValue(), 'Make it 50, or 100')
  await card.getByRole('button', { name: 'Close' }).click()
  assert.equal(await t.answer(), 'Leave without sending your reply?')
  await card.waitFor({ state: 'detached' })
})

test('Changes: + on another line asks before it takes the place of the note you are writing', async () => {
  const api = join(w.root, 'projects', 'api')
  const git = (...a) => assert.equal(spawnSync('git', ['-C', api, '-c', 'user.name=Test', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...a]).status, 0)
  writeFileSync(join(api, 'login.js'), 'one\ntwo\nthree\n')
  git('add', '.')
  git('commit', '-qm', 'Start')
  writeFileSync(join(api, 'login.js'), 'one\ntwo and a half\nthree and a half\n')
  const changes = page.getByTestId('changes')
  const note = changes.getByRole('textbox', { name: 'Note to login-bug' })
  const plus = async (text, n) => {
    await changes.locator('.cd-add').filter({ hasText: text }).first().hover()
    await changes.getByRole('button', { name: `Note to login-bug on line ${n}` }).first().click()
  }
  const on = n => changes.getByRole('form', { name: `Note to login-bug on line ${n}` })
  await nav('session')
  await page.locator('aside[aria-label=Agents] [data-agent=s-done]').click()
  await page.getByTestId('session-title').filter({ hasText: 'login-bug' }).waitFor()
  await page.getByRole('tab', { name: /^Changes/ }).click()
  await plus('two and a half', 2)
  await note.fill('Why a half?')
  await plus('two and a half', 2)
  assert.equal(await note.inputValue(), 'Why a half?')
  await plus('three and a half', 3)
  assert.equal(await t.answer(false), 'Leave without sending your note?')
  assert.deepEqual([await on(2).count(), await note.inputValue()], [1, 'Why a half?'])
  await plus('three and a half', 3)
  await t.answer()
  await on(3).waitFor()
  assert.equal(await note.inputValue(), '')
  await plus('two and a half', 2)
  await on(2).waitFor()
  await changes.getByRole('button', { name: 'Cancel' }).click()
})

test('Todo: Enter adds nothing and closes nothing without a title, or while a picture is still being added', async () => {
  await nav('todo')
  const quick = page.getByLabel('Describe a todo')
  const add = page.getByRole('dialog', { name: 'Add a todo' })
  const title = add.getByLabel('Title')
  const open = () => page.getByRole('button', { name: 'Add by hand' }).click()
  await quick.fill('')
  await open()
  await title.press('Enter')
  await t.painted()
  assert.equal(await add.count(), 1)
  await add.getByRole('button', { name: 'Cancel', exact: true }).click()

  await quick.fill('Header is off')
  await open()
  await t.app.evaluate(({ ipcMain }) => {
    const handlers = ipcMain._invokeHandlers
    const real = handlers.get('api:upload')
    const held = new Promise(done => void (globalThis.letUpload = done))
    handlers.set('api:upload', async (...a) => {
      await held
      return real(...a)
    })
  })
  await add.getByLabel('Images to attach').setInputFiles({ name: 'broken.png', mimeType: 'image/png', buffer: Buffer.from(PNG, 'base64') })
  await until('the upload under way', () => add.getByRole('button', { name: 'Add todo' }).isDisabled())
  await title.press('Enter')
  await t.painted()
  assert.equal(await add.count(), 1)
  await t.app.evaluate(() => globalThis.letUpload())
  await add.getByRole('button', { name: /^Open Image/ }).waitFor()
  await title.press('Enter')
  await add.waitFor({ state: 'detached' })
  await until('the todo', async () => (await d.get('/v1/todos')).body.todos.some(x => x.title === 'Header is off'))
})

test('Settings: what you write in another environment stays when the removed one is gone', async () => {
  const gone = (await d.call('POST', '/v1/environments', { name: 'Old QA', variables: [] })).body
  await d.call('POST', '/v1/environments', { name: 'New QA', variables: [] })
  await nav('settings')
  await page.locator('[data-section=environments]').click()
  const panel = page.getByTestId('environments')
  await panel.getByText('Old QA', { exact: true }).click()
  await panel.getByRole('form', { name: 'Old QA' }).waitFor()
  const release = await holdCalls(t.app, 'DELETE', `/v1/environments/${gone.id}`)
  await panel.getByRole('button', { name: 'Remove environment' }).click()
  await t.answer()
  await release.isHeld()
  await panel.getByText('New QA', { exact: true }).click()
  await panel.getByRole('form', { name: 'New QA' }).waitFor()
  await panel.getByLabel('Nickname').fill('Newer QA')
  await release()
  await panel.getByText('Old QA', { exact: true }).waitFor({ state: 'detached' })
  await t.settled()
  assert.equal(await panel.getByLabel('Nickname').inputValue(), 'Newer QA')
  await nav('board')
  await t.answer()
})

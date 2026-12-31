import assert from 'node:assert/strict'
import { appendFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { CHOICES, QUESTIONS, chatIn, linesOf, parserTalk, reply, said, transcriptIn, uses } from '../../tests/e2e/chat-world.mjs'
import { changedRepo } from './changed-repo.mjs'
import { launch, until } from './harness.mjs'

let t
const chat = () => t.page.getByTestId('chat')
const box = () => chat().getByRole('textbox', { name: /^Message/ })
const open = async id => {
  await t.nav('board')
  await t.page.locator(`main [data-agent=${id}]`).first().click()
  await chat().waitFor()
}

const talkOf = n => Array.from({ length: n }, (_, i) => [said(`Question ${i}`), reply(`Answer ${i}`)]).flat()
const placeOf = async at => Math.round((await at.boundingBox()).y)

before(async () => {
  t = await launch({
    prepare: w => {
      w.box.settings({ 'general.agentView': 'chat' })
      w.box.write(join(w.root, 'no-commands'), '')
      changedRepo(join(w.root, 'projects', 'api'))
      chatIn(w, { id: 's-work', job: 'job-work', folder: 'web', status: 'busy', entries: [...parserTalk, reply('Checking the callers.'), uses('p5', 'Read', { file_path: 'src/import.js' })] })
      chatIn(w, { id: 's-perm', job: 'job-perm', folder: 'api', status: 'waiting', entries: [said('Find the flaky test'), uses('b1', 'Bash', { command: 'npm test -- checkout' })], permission: { id: 'b1', command: 'npm test -- checkout', choices: CHOICES } })
      writeFileSync(transcriptIn(w, 's-past', 'api'), linesOf(talkOf(300)))
      chatIn(w, { id: 's-done', job: 'job-done', folder: 'api', status: 'waiting', entries: [said('Fix it'), uses('ask', 'AskUserQuestion', { questions: QUESTIONS })], asked: 'ask', questions: QUESTIONS })
    },
  })
  t.page.setDefaultTimeout(10_000)
})
after(async () => {
  await t?.close()
})

test('chat: the talk with its tool calls folded, the last ones open, and a patch on a click', async () => {
  await open('s-work')
  await chat().getByText('The loop in').waitFor()
  await chat().getByRole('button', { name: 'Edited 1 file, ran 1 command' }).click()
  await chat().getByRole('button', { name: /^Edit src\/parse\.js/ }).click()
  await chat().getByText('+ if (line) push(line)').waitFor()
  await chat().getByText('src/import.js', { exact: true }).waitFor()
})

test('chat: a / list Claude Code couldn’t give is asked for again the next time / opens it', async () => {
  await open('s-work')
  const options = () => chat().getByRole('option')
  await t.settled()
  await box().fill('/')
  assert.equal(await options().count(), 0, 'no skill is installed here, so the short list is empty')
  rmSync(join(t.w.root, 'no-commands'))
  await box().fill('')
  await box().fill('/')
  await options().filter({ hasText: '/resume' }).first().waitFor()
  await box().fill('')
})

test('chat: each new line shows soon after it is written, long before the app would ask by itself', async () => {
  await open('s-work')
  await chat().getByText('Checking the callers.').waitFor()
  await t.settled()
  const from = performance.now()
  for (let i = 0; i < 8; i++) {
    appendFileSync(transcriptIn(t.w, 's-work', 'web'), linesOf([reply(`Caller ${i} is fine.`)]))
    // ast-grep-ignore: await-in-loop
    await chat().getByText(`Caller ${i} is fine.`).waitFor()
  }
  const ms = performance.now() - from
  assert.ok(ms < 4000, `8 lines, each written once the one before showed, took ${Math.round(ms)} ms. An app that only asks once a second takes 8000`)
})

const holdOlder = () =>
  t.app.evaluate(({ ipcMain }) => {
    const real = ipcMain._invokeHandlers.get('api:call')
    const released = new Promise(done => (globalThis.letOlderCome = done))
    ipcMain._invokeHandlers.set('api:call', async (e, method, path, ...rest) => {
      if (path.includes('/chat?before=')) {
        await released
        ipcMain._invokeHandlers.set('api:call', real)
      }
      return real(e, method, path, ...rest)
    })
  })

test('chat: Show older keeps your place, also when a new line comes meanwhile', async () => {
  chatIn(t.w, { id: 's-work', job: 'job-work', folder: 'web', status: 'busy', entries: talkOf(150) })
  await open('s-work')
  const top = chat().getByText('Answer 110', { exact: true })
  await top.waitFor()
  await chat().getByRole('log', { name: 'Chat' }).evaluate(el => el.scrollTo(0, 0))
  const first = chat().getByText('Question 110', { exact: true })
  const before = await placeOf(first)
  await holdOlder()
  await chat().getByRole('button', { name: 'Show older' }).click()
  appendFileSync(transcriptIn(t.w, 's-work', 'web'), linesOf([reply('A new one below.')]))
  await chat().getByText('A new one below.').waitFor({ state: 'attached' })
  await t.app.evaluate(() => globalThis.letOlderCome())
  await chat().getByText('Question 70', { exact: true }).waitFor({ state: 'attached' })
  assert.ok(Math.abs((await placeOf(first)) - before) <= 40, 'the message you were at is still there')
})

test('a past chat: Show older adds the older messages and leaves the ones on screen as they are', async () => {
  await t.nav('session')
  const past = t.page.locator('[data-past=s-past]')
  const head = t.page.locator('[data-group=past] .side-group-head')
  if ((await head.getAttribute('aria-expanded')) !== 'true') await head.click()
  await past.click()
  const log = t.page.getByRole('log', { name: 'Transcript, read-only' })
  await log.getByText('Answer 299', { exact: true }).waitFor()
  const first = log.getByText('Question 200', { exact: true })
  await log.locator('.transcript-body').evaluate(el => {
    el.scrollTo(0, 0)
    globalThis.redrawn = 0
    new MutationObserver(list => (globalThis.redrawn += list.reduce((n, m) => n + [...m.removedNodes].filter(x => x.classList?.contains('turn')).length, 0))).observe(el, { childList: true })
  })
  const before = await placeOf(first)
  await log.getByRole('button', { name: 'Show older' }).click()
  await log.getByText('Question 100', { exact: true }).waitFor({ state: 'attached' })
  assert.equal(await t.page.evaluate(() => globalThis.redrawn), 0, 'no message that was there is drawn again')
  assert.ok(Math.abs((await placeOf(first)) - before) <= 40, 'the message you were at is still there')
  await log.getByRole('button', { name: 'Show older' }).click()
  await log.getByText('Question 0', { exact: true }).waitFor({ state: 'attached' })
  assert.equal(await log.getByRole('button', { name: 'Show older' }).count(), 0)
  assert.equal(await log.getByText(/^Question \d+$/).count(), 300)
})

test('the ring turns while an agent works, and holds still on a count and with reduced motion', async () => {
  const turning = at => at.locator('.glyph').first().evaluate(n => getComputedStyle(n).animationName)
  await open('s-work')
  assert.equal(await turning(chat().getByRole('status').filter({ hasText: 'Working' })), 'spin')
  await t.page.emulateMedia({ reducedMotion: 'reduce' })
  assert.equal(await turning(chat().getByRole('status').filter({ hasText: 'Working' })), 'none')
  await t.page.emulateMedia({ reducedMotion: 'no-preference' })
  await t.nav('board')
  assert.equal(await turning(t.page.getByRole('button', { name: /^\d+ working$/ })), 'none')
})

test('the words shimmer while an agent works, and hold still on a heading and with reduced motion', async () => {
  const LIGHT = ['shimmer', 'text', 'linear-gradient']
  const STILL = ['none', 'border-box', 'none']
  const moving = at =>
    at.first().evaluate(n => {
      const { animationName, backgroundClip, backgroundImage } = getComputedStyle(n)
      return [animationName, backgroundClip, backgroundImage.split('(')[0]]
    })
  const line = () => chat().getByRole('status').getByText('Working ·')
  const card = () => t.page.locator('section[aria-label=Working] [data-agent=s-work] .card-doing')
  const badge = () => t.page.locator('.session-name .badge .ellipsis')
  await open('s-work')
  assert.deepEqual(await moving(line()), LIGHT)
  assert.deepEqual(await moving(badge()), LIGHT)
  await t.page.emulateMedia({ reducedMotion: 'reduce' })
  assert.deepEqual(await moving(line()), STILL)
  assert.deepEqual(await moving(badge()), STILL)
  await t.page.emulateMedia({ reducedMotion: 'no-preference' })
  await t.nav('board')
  assert.deepEqual(await moving(card()), LIGHT)
  assert.deepEqual(await moving(t.page.locator('section[aria-label=Working] h2 .badge .ellipsis')), STILL)
})

test('chat: / filters the skills as you type, Tab picks one, and its hint shows until you write', async () => {
  await open('s-work')
  const options = () => chat().getByRole('option')
  await box().fill('/')
  await until('the whole list', async () => (await options().count()) > 8)
  await box().fill('/dmchk')
  await until('one match', async () => (await options().count()) === 1)
  assert.match(await options().first().textContent(), /\/dominus:check/)
  await box().press('Tab')
  assert.equal(await box().inputValue(), '/dominus:check ')
  await chat().getByText('[ticket | PR | branch]').waitFor()
  await box().fill('/rev')
  await until('review first', async () => /^\/review/.test(await options().first().textContent()))
  await box().press('ArrowDown')
  await box().press('Enter')
  assert.equal(await box().inputValue(), '/dominus:review ')
  await box().fill('/rev')
  await options().first().waitFor()
  await box().press('Escape')
  assert.equal(await options().count(), 0)
  await box().fill('')
})

test('chat: Send shows once there is text, and Stop takes its place while the agent works', async () => {
  const send = () => chat().getByRole('button', { name: 'Send', exact: true })
  const stop = () => chat().getByRole('button', { name: 'Stop this turn' })
  await open('s-work')
  await stop().waitFor()
  assert.equal(await send().count(), 0)
  await box().fill('And the tests')
  await send().waitFor()
  assert.equal(await stop().count(), 0)
  await box().fill('')
  await send().waitFor({ state: 'detached' })
  await open('s-perm')
  assert.deepEqual([await send().count(), await stop().count()], [0, 0])
})

test('chat: a permission prompt is answered from its card', async () => {
  await open('s-perm')
  const card = chat().getByRole('region', { name: 'Permission' })
  await card.getByText('npm test -- checkout').waitFor()
  await card.getByRole('button', { name: 'Yes', exact: true }).click()
  await card.waitFor({ state: 'detached' })
  await chat().getByText('12 passed').waitFor()
})

test('chat: your own answer to a question keeps what was typed, and Enter goes on', async () => {
  await open('s-done')
  await chat().getByText('Something else').click()
  const answer = chat().getByRole('textbox', { name: 'Your answer' })
  await answer.fill('Use a real clock\nand wait')
  await answer.press('Enter')
  await chat().getByText('2 of 2').waitFor()
  await chat().getByRole('button', { name: 'Back' }).click()
  assert.equal(await answer.inputValue(), 'Use a real clock\nand wait')
})

test('chat: questions one after the other, then the answers in the talk', async () => {
  await open('s-done')
  await chat().getByText('Fake the clock').click()
  await chat().getByRole('button', { name: 'Next' }).click()
  await chat().getByRole('checkbox', { name: /^Login/ }).check()
  await chat().getByRole('button', { name: 'Send answers' }).click()
  await until('the answers', async () => (await chat().getByRole('definition').allInnerTexts()).join() === 'Fake the clock,Login')
})

test('chat: a message goes out on Enter, and a command with a menu points at the terminal', async () => {
  await open('s-done')
  await box().fill('Now the login test')
  await box().press('Enter')
  assert.equal(await box().inputValue(), '')
  await chat().getByText('Now the login test').waitFor()
  await box().fill('/model ')
  await box().press('Enter')
  await chat().getByText('/model opened a menu').waitFor()
  await chat().getByRole('button', { name: 'Open terminal' }).click()
  await t.page.getByTestId('terminal').waitFor()
  assert.equal(await t.page.getByRole('tab', { name: 'Chat', exact: true }).getAttribute('aria-selected'), 'true')
  assert.equal(await t.page.getByRole('tab', { name: 'Terminal', exact: true }).count(), 0)
  await t.page.getByRole('button', { name: 'Back to chat' }).click()
  await box().waitFor()
  assert.equal(await t.page.getByTestId('terminal').count(), 0)
})

test('chat: a note from Changes is refused, not added to unsent text in the terminal you opened', async () => {
  chatIn(t.w, { id: 's-done', job: 'job-done', folder: 'api', entries: [said('Fix it')], typed: 'half a thought' })
  await open('s-done')
  await box().fill('Carry on')
  await box().press('Enter')
  await chat().getByRole('button', { name: 'Open terminal' }).click()
  await t.page.getByTestId('terminal').waitFor()
  await t.page.getByRole('tab', { name: /^Changes/ }).click()
  await t.page.getByRole('radio', { name: 'Inline' }).click()
  await t.page.getByTestId('diff-body').locator('.cd-line.cd-add').first().hover()
  await t.page.getByRole('button', { name: /^Note to login-bug on line/ }).first().click()
  await t.page.getByRole('form', { name: /^Note to login-bug/ }).locator('textarea').fill('Why this line?')
  await t.page.getByRole('button', { name: 'Send to login-bug' }).click()
  await t.page.getByText(/^Couldn’t type into login-bug’s terminal: There is unsent text/).waitFor()
})

test('chat: Open terminal in a pop-out brings the terminal there from the main window', async () => {
  await open('s-perm')
  await box().fill('/model ')
  await box().press('Enter')
  await chat().getByRole('button', { name: 'Open terminal' }).click()
  await t.page.getByTestId('terminal').waitFor()
  await t.page.evaluate(() => window.dominus.win.popOut({ kind: 'agent', id: 's-perm', tab: 'chat' }))
  const pop = await until('the pop-out', () => t.app.windows().find(p => p.url().endsWith('#pop/agent/s-perm/chat')))
  await pop.getByRole('textbox', { name: /^Message/ }).fill('/model ')
  await pop.getByRole('textbox', { name: /^Message/ }).press('Enter')
  await pop.getByRole('button', { name: 'Open terminal' }).click()
  await pop.getByTestId('terminal').waitFor()
  await t.page.getByTestId('elsewhere').getByText('This terminal is open in its own window.').waitFor()
})

test('chat: the setting puts the terminal in the same tab', async () => {
  await t.d.call('PATCH', '/v1/settings', { 'general.agentView': 'terminal' })
  await t.nav('board')
  await t.page.locator('main [data-agent=s-work]').first().click()
  await t.page.getByTestId('terminal').waitFor()
  assert.equal(await t.page.getByRole('tab', { name: 'Chat', exact: true }).getAttribute('aria-selected'), 'true')
  assert.equal(await t.page.getByRole('tab', { name: 'Terminal', exact: true }).count(), 0)
})

import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { chatIn, linesOf, reply, transcriptIn } from '../../tests/e2e/chat-world.mjs'
import { PNG, launch, until } from './harness.mjs'

let t
const chat = () => t.page.getByTestId('chat')
const box = () => chat().getByRole('textbox', { name: /^Message/ })
const open = async id => {
  await t.nav('board')
  await t.page.locator(`main [data-agent=${id}]`).first().click()
  await chat().waitFor()
}

before(async () => {
  t = await launch({ prepare: w => w.box.settings({ 'general.agentView': 'chat' }) })
  t.page.setDefaultTimeout(10_000)
})
after(async () => {
  await t?.close()
})

test('chat: an image you attached waits with your words while you look at another agent or the terminal', async () => {
  const thumb = () => chat().getByRole('button', { name: /^Open Image/ })
  chatIn(t.w, { id: 's-done', job: 'job-done', folder: 'api', entries: [reply('What should it look like?')], typed: 'half a tho' })
  await open('s-done')
  await chat().getByText('What should it look like?', { exact: true }).waitFor()
  await chat().getByLabel('Images to attach').setInputFiles({ name: 'broken.png', mimeType: 'image/png', buffer: Buffer.from(PNG, 'base64') })
  await thumb().waitFor()
  await box().fill('Make it look like this')
  await open('s-work')
  assert.equal(await thumb().count(), 0)
  await open('s-done')
  assert.equal(await box().inputValue(), 'Make it look like this')
  await thumb().waitFor()
  await until('the picture itself', () => thumb().locator('img').evaluate(el => el.complete && el.naturalWidth > 0))
  await box().press('Enter')
  await chat().getByText(/^Not sent\. There is unsent text/).waitFor()
  await chat().getByRole('button', { name: 'Open terminal' }).click()
  await t.page.getByTestId('terminal').waitFor()
  await t.page.getByRole('button', { name: 'Back to chat' }).click()
  assert.equal(await box().inputValue(), 'Make it look like this')
  await thumb().waitFor()
  await chat().getByRole('button', { name: /^Remove/ }).click()
  await box().fill('')
})

test('chat: an agent that starts over with /clear stays open, in the main window and in its own', async () => {
  const session = join(t.w.box.claude, 'sessions', 's-done.json')
  const was = readFileSync(session, 'utf8')
  await open('s-done')
  await t.page.evaluate(() => window.dominus.win.popOut({ kind: 'agent', id: 's-done', tab: 'chat' }))
  const pop = await until('the pop-out', () => t.app.windows().find(p => p.url().endsWith('#pop/agent/s-done/chat')))
  await pop.getByTestId('chat').waitFor()
  writeFileSync(transcriptIn(t.w, 's-cleared', 'api'), linesOf([reply('A clean start.')]))
  writeFileSync(session, JSON.stringify({ ...JSON.parse(was), sessionId: 's-cleared' }))
  await pop.getByText('A clean start.', { exact: true }).waitFor()
  await until('the pop-out’s new address', () => pop.url().endsWith('#pop/agent/s-cleared/chat'))
  await chat().getByText('A clean start.', { exact: true }).waitFor()
  await t.page.locator('aside[aria-label=Agents] [data-agent=s-cleared][aria-current=page]').waitFor()
  await pop.close()
  writeFileSync(session, was)
  await t.page.locator('[data-agent=s-done]').first().waitFor()
})

test('chat: a message that waited when the agent restarted is shown as not delivered, goes back in the box, and is there once when sent again', async () => {
  const text = 'Also fix the docs'
  const waits = { type: 'queue-operation', operation: 'enqueue', timestamp: new Date(Date.now() - 120_000).toISOString(), content: text }
  const entries = [reply('On the parser.'), waits]
  const mine = { id: 's-done', job: 'job-done', folder: 'api' }
  chatIn(t.w, { ...mine, entries, startedAt: Date.now() - 600_000 })
  await open('s-done')
  await chat().getByText('Waits for this step to end').waitFor()
  chatIn(t.w, { ...mine, entries: [...entries, reply('Back again.')], startedAt: Date.now() - 60_000 })
  await chat().getByText(/^Not delivered/).waitFor()
  assert.equal(await chat().getByText('Waits for this step to end').count(), 0)
  await chat().getByRole('button', { name: 'Put it in the message box' }).click()
  assert.equal(await box().inputValue(), text)
  await box().press('Enter')
  await chat().getByText(/^Not delivered/).waitFor({ state: 'detached' })
  await until('the message once', async () => (await chat().getByText(text, { exact: true }).count()) === 1)
})

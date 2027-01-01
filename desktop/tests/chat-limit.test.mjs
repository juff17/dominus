import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { chatIn, reply, said } from '../../tests/e2e/chat-world.mjs'
import { launch } from './harness.mjs'

let t
const chat = () => t.page.getByTestId('chat')
const limitEntry = () => ({ type: 'assistant', timestamp: new Date().toISOString(), isApiErrorMessage: true, apiError: 'usage_limit_reached', message: { role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text: "You've hit your 5-hour limit · resets 5:50pm (America/New_York)" }] } })

before(async () => {
  t = await launch({
    prepare: w => {
      w.box.settings({ 'general.agentView': 'chat' })
      w.box.write(join(w.root, 'no-commands'), '')
      chatIn(w, { id: 's-done', job: 'job-done', folder: 'api', status: 'idle', limit: '5:50pm', entries: [said('Go'), limitEntry()] })
    },
  })
  t.page.setDefaultTimeout(10_000)
})
after(async () => {
  await t?.close()
})

test('chat: a usage limit shows its auto-continue notice from the terminal beneath the error', async () => {
  await t.nav('board')
  await t.page.locator('main [data-agent=s-done]').first().click()
  await chat().waitFor()
  await chat().getByText("You've hit your 5-hour limit · resets 5:50pm (America/New_York)").waitFor()
  await chat().getByRole('status').getByText('Continuing automatically at 5:50pm').waitFor()
  await chat().getByRole('button', { name: 'Open terminal' }).waitFor()
  chatIn(t.w, { id: 's-done', job: 'job-done', folder: 'api', status: 'idle', entries: [said('Go'), limitEntry(), reply('Back now.')] })
  await chat().getByText('Back now.').waitFor()
  await chat().getByText('Continuing automatically at 5:50pm').waitFor({ state: 'detached' })
})

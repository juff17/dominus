import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { chatIn, got, reply, said, uses } from '../../tests/e2e/chat-world.mjs'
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
  await chat().getByRole('status').getByText('5-hour limit reached').waitFor()
  await chat().getByRole('button', { name: 'Open terminal' }).waitFor()
  chatIn(t.w, { id: 's-done', job: 'job-done', folder: 'api', status: 'idle', entries: [said('Go'), limitEntry(), reply('Back now.')] })
  await chat().getByText('Back now.').waitFor()
  await chat().getByText('Continuing automatically at 5:50pm').waitFor({ state: 'detached' })
})

test('chat: commands that still run in the background are listed in the strip until they end', async () => {
  const soak = [said('Go'), uses('b1', 'Bash', { command: 'npm run soak', description: 'Soak test', run_in_background: true }), got('b1', 'started', { backgroundTaskId: 'bg1' })]
  chatIn(t.w, { id: 's-done', job: 'job-done', folder: 'api', status: 'idle', entries: soak })
  const strip = chat().getByRole('region', { name: 'Tasks and agents' })
  await strip.getByText('1 command', { exact: true }).waitFor()
  await strip.getByRole('button').first().click()
  await strip.getByRole('list', { name: 'Background commands' }).getByText('npm run soak').waitFor()
  chatIn(t.w, { id: 's-done', job: 'job-done', folder: 'api', status: 'idle', entries: [...soak, said('<task-notification>\n<task-id>bg1</task-id>\n<status>completed</status>\n<summary>Soak done</summary>\n</task-notification>')] })
  await strip.waitFor({ state: 'detached' })
})

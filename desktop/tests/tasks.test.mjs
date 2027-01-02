import assert from 'node:assert/strict'
import { appendFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, beforeEach, test } from 'node:test'
import { PNG, draftWriter, launch, until } from './harness.mjs'

const PR = 'https://github.com/jd/dot-demo/pull/44'

let t
let w
let d
let page
let nav

before(async () => {
  t = await launch()
  ;({ w, d, page, nav } = t)
})

after(async () => {
  await t?.close()
})

beforeEach(async () => {
  await t.escape()
})

const started = async (from, what) => until(what, async () => w.calls('claude-calls').slice(from).find(c => c.args[0] === '--session-id'))

async function agentWrites(id, ...entries) {
  const projects = join(w.box.claude, 'projects')
  const file = await until('its transcript', () => readdirSync(projects, { recursive: true }).map(String).find(f => f.endsWith(`${id}.jsonl`)))
  appendFileSync(join(projects, file), entries.map(e => `${JSON.stringify({ timestamp: new Date().toISOString(), ...e })}\n`).join(''))
}

test('answer an agent: open the one that needs you from the Board, type, and it gets the words', async () => {
  await nav('board')
  await page.getByRole('region', { name: 'Needs you' }).getByRole('button', { name: /flaky-test/ }).click()
  await page.getByTestId('session-title').filter({ hasText: 'flaky-test' }).waitFor()
  const term = page.getByTestId('terminal')
  await until('its terminal', async () => /attached to job-perm/.test(await term.innerText()))
  await term.click()
  await page.keyboard.type('yes please\n')
  await until('the agent to hear it', () => w.calls('typed').some(x => x.job === 'job-perm' && x.text.includes('yes please')))
  await until('the words on screen', async () => /yes please/.test(await term.innerText()))
})

test('watch a PR: pick it, see its monitor run and what happens on it, then stop the monitor', async () => {
  await d.call('POST', '/v1/prs/refresh?wait=true')
  await nav('monitors')
  await t.view('PRs').click()
  await page.getByRole('row', { name: /jd\/dot-demo #44/ }).getByRole('checkbox').check()
  const form = page.getByRole('complementary', { name: 'Add a monitor' })
  await form.getByRole('radio', { name: '24h' }).click()
  await form.getByLabel('Images to attach').setInputFiles({ name: 'broken.png', mimeType: 'image/png', buffer: Buffer.from(PNG, 'base64') })
  await form.getByRole('button', { name: 'Open Image #1' }).waitFor()
  const from = w.calls('claude-calls').length
  await form.getByRole('button', { name: 'Add monitor' }).click()
  const { args } = await started(from, 'the babysitter')
  assert.match(args.at(-1), new RegExp(`^/dominus:pr-babysit ${RegExp.escape(PR)}`))
  assert.match(args.at(-1), /\[Image #1\] is \/\S+\.png\b/)

  await agentWrites(
    args[1],
    { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'm1', name: 'Monitor', input: { command: 'sleep 86403', description: 'dot-demo #44' } }] } },
    { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'm1', content: 'Monitor started (task t1, expires in 8h)' }] } },
    { type: 'user', message: { role: 'user', content: '<task-notification>\n<task-id>t1</task-id>\n<summary>Monitor event: "dot-demo #44"</summary>\n<event>[pipeline] passed for aaaaaaaa in 5m, 0 of 2 checks failed | lint ✓ · unit ✓</event>\n</task-notification>' } },
  )
  await t.view('Running').click()
  const running = page.getByRole('region', { name: 'Running monitors' })
  await running.getByRole('article', { name: 'jd/dot-demo #44' }).getByRole('button', { name: /^Monitor/ }).click()
  const watched = page.getByRole('complementary', { name: 'Selected monitor' })
  const events = watched.getByRole('region', { name: 'Events' })
  const showEvents = watched.getByRole('button', { name: 'Show Events' })
  await showEvents.click()
  await events.getByText(/passed/).first().waitFor()

  await running.getByRole('article', { name: 'jd/gizmo #77' }).getByRole('button', { name: /^Monitor/ }).click()
  await showEvents.waitFor()
  assert.equal(await events.count(), 0)
  await t.more('Stop monitor', watched)
  assert.match(await t.answer(true), /^Stop monitor PR #77 pipeline\?/)
  await until('it to leave the running monitors', async () => !(await d.get('/v1/monitors')).body.monitors.some(m => m.key === 's-mon:t1' && m.group !== 'ended'))
})

test('move a ticket: drag its card to another column, Jira moves it, and it stays there', async () => {
  await nav('tickets')
  const mine = page.getByRole('main', { name: 'Tickets' }).getByRole('region', { name: 'Mine' })
  const card = mine.getByRole('group', { name: 'In Progress' }).locator('[data-ticket=ENG-2]')
  await card.waitFor()
  const target = mine.getByRole('group', { name: 'In Review' })
  await card.dragTo(target)
  await until('Jira to be asked', () => w.calls('jira-calls').some(c => c.url.endsWith('/issue/ENG-2/transitions') && c.body.transition.id === '41'))
  await target.locator('[data-ticket=ENG-2]:not([data-moving])').waitFor()
  const readAt = async () => (await d.get('/v1/tickets')).body.fetchedAt
  const before = await readAt()
  await page.getByRole('button', { name: 'Refresh' }).click()
  await until('the board read again', async () => (await readAt()) > before)
  await t.settled()
  await target.locator('[data-ticket=ENG-2]').waitFor()
})

test('write a ticket: ask for a draft, read it, fill what Jira needs and submit it', async () => {
  await nav('tickets')
  await page.getByRole('button', { name: 'Create ticket' }).first().click()
  const ask = page.getByRole('dialog', { name: 'Create ticket' })
  await ask.getByRole('textbox', { name: 'Describe the ticket' }).fill('Show how long a gate waited')
  await ask.getByRole('button', { name: 'Write draft' }).click()
  const { id } = await until('the draft', async () => (await d.get('/v1/tickets/drafts')).body.drafts.find(x => x.ask === 'Show how long a gate waited'))
  const write = await draftWriter(w, d, id)
  await write(0, '[api] Show the gate’s wait', 'As a user, I want to see how long a gate waited.')

  await page.getByRole('tab', { name: /Drafts/ }).click()
  await page.locator(`[data-draft="${id}"]`).click()
  const card = page.getByRole('dialog', { name: /Ticket draft/ })
  await card.getByText('As a user, I want to see how long a gate waited.').waitFor()
  await card.getByLabel('Type').selectOption({ label: 'Story' })
  await card.getByLabel('Sprint Team').selectOption({ label: 'Billing' })
  await until('the field saved', async () => (await d.get(`/v1/tickets/drafts/${id}`)).body.fields.custom?.customfield_10050 === '7')
  await card.getByRole('button', { name: 'Submit to Jira' }).click()
  await card.waitFor({ state: 'detached' })
  const [filed] = w.calls('jira-calls').filter(c => c.url.endsWith('/rest/api/2/issue'))
  assert.equal(filed.body.fields.summary, '[api] Show the gate’s wait')
  assert.match(filed.body.fields.description, /how long a gate waited/)
  assert.deepEqual(filed.body.fields.customfield_10050, { id: '7' })
  await page.getByRole('radio', { name: /^History/ }).click()
  await page.getByText('ENG-5').first().waitFor()
})

test('write a ticket: nothing is sent while an image uploads', async () => {
  await nav('tickets')
  await page.getByRole('button', { name: 'Create ticket' }).first().click()
  const ask = page.getByRole('dialog', { name: 'Create ticket' })
  const box = ask.getByRole('textbox', { name: 'Describe the ticket' })
  const write = ask.getByRole('button', { name: 'Write draft' })
  await box.fill('Show the broken page')
  assert.equal(await until('the button to work', () => write.isEnabled()), true)
  const release = await t.holdUploads()
  await ask.getByLabel('Images to attach').setInputFiles({ name: 'broken.png', mimeType: 'image/png', buffer: Buffer.from(PNG, 'base64') })
  await until('the button to wait', () => write.isDisabled())
  await release()
  await ask.getByRole('button', { name: 'Open Image #1' }).waitFor()
  await write.click()
  const made = await until('the draft', async () => (await d.get('/v1/tickets/drafts')).body.drafts.find(x => x.ask === 'Show the broken page'))
  assert.equal(made.images.length, 1)
})

test('a draft’s writer turns its ring and shimmers in the open card', async () => {
  await d.call('POST', '/v1/tickets/refresh?wait=true')
  const { id } = (await d.call('POST', '/v1/tickets/drafts', { ask: 'Name the gate' })).body
  await draftWriter(w, d, id)
  await nav('tickets')
  await page.getByRole('tab', { name: /Drafts/ }).click()
  await page.getByRole('radio', { name: /^Drafts/ }).click()
  await page.locator(`[data-draft="${id}"]`).click()
  const badge = page.getByRole('dialog', { name: /Ticket draft/ }).locator('.draft-part .badge').filter({ hasText: 'Working' })
  await badge.waitFor()
  const motion = part => badge.locator(part).evaluate(n => [getComputedStyle(n).display !== 'none', getComputedStyle(n).animationName])
  assert.deepEqual(await motion('.glyph.turns'), [true, 'spin'])
  assert.deepEqual(await motion('.light'), [true, 'shimmer'])
  assert.deepEqual(await motion('.light > span'), [true, 'shimmer-words'])
})

test('note a draft: Send sends the note, Escape closes a reply, and Enter sends one', async () => {
  const { id } = (await d.call('POST', '/v1/tickets/drafts', { ask: 'Limit the exports' })).body
  const write = await draftWriter(w, d, id)
  await write(0, '[api] Limit the exports', 'First words')
  const notes = async () => (await d.get(`/v1/tickets/drafts/${id}`)).body.notes
  await nav('tickets')
  await page.getByRole('tab', { name: /Drafts/ }).click()
  await page.getByRole('radio', { name: /^Drafts/ }).click()
  await page.locator(`[data-draft="${id}"]`).click()
  const card = page.getByRole('dialog', { name: /Ticket draft/ })
  const note = card.getByRole('textbox', { name: 'Note to the agent' })
  await note.fill('Say who asked')
  await card.getByRole('button', { name: 'Send', exact: true }).click()
  const [first] = await until('the note', async () => ((await notes()).length ? notes() : null))
  assert.equal(first.text, 'Say who asked')
  await until('an empty box', async () => (await note.inputValue()) === '')
  await write(1, '[api] Limit the exports', 'Second words', { answering: [first.id], reply: 'Added.' })
  const open = card.getByRole('button', { name: 'Reply', exact: true })
  const reply = card.getByRole('textbox', { name: 'Reply to the agent' })
  await open.click()
  await reply.press('Escape')
  await reply.waitFor({ state: 'detached' })
  await open.click()
  await reply.fill('Shorter')
  await reply.press('Enter')
  await until('the reply', async () => (await notes()).some(n => n.text === 'Shorter' && n.replyTo === first.id))
  await reply.waitFor({ state: 'detached' })
})

test('arrange the Hub: drag a widget, make it taller, remove one, undo, and find it so again', async () => {
  await nav('hub')
  const hub = page.getByRole('main', { name: 'Hub' })
  const widget = name => hub.getByRole('region', { name, exact: true })
  const place = async name => {
    const { y, height } = await widget(name).boundingBox()
    return { y, height: Math.round(height) }
  }
  await widget('Notes').waitFor()
  await page.getByRole('button', { name: 'Edit layout' }).click()

  const grip = await widget('Notes').getByRole('heading', { name: 'Notes' }).boundingBox()
  const over = await widget('Tickets').boundingBox()
  await page.mouse.move(grip.x + grip.width + 30, grip.y + grip.height / 2)
  await page.mouse.down()
  await page.mouse.move(grip.x + grip.width + 30, over.y + 10, { steps: 10 })
  await page.mouse.up()
  await until('Notes above Tickets', async () => (await place('Notes')).y < (await place('Tickets')).y)

  const { height } = await place('Notes')
  await widget('Notes').getByRole('button', { name: /^Move Notes with the arrow keys/ }).press('Shift+ArrowDown')
  await until('Notes taller', async () => (await place('Notes')).height > height)

  await widget('Monitors').getByRole('button', { name: 'Remove Monitors' }).click()
  await widget('Monitors').waitFor({ state: 'detached' })
  await t.toast().getByRole('button', { name: 'Undo' }).click()
  await widget('Monitors').waitFor()
  await widget('PRs').getByRole('button', { name: 'Remove PRs' }).click()
  await widget('PRs').waitFor({ state: 'detached' })
  await page.getByTestId('titlebar').getByRole('button', { name: 'Done' }).click()

  await until('the layout saved', async () => !(await d.get('/v1/hub')).body.widgets.some(x => x.type === 'prs'))
  await page.reload()
  await nav('board')
  await nav('hub')
  await page.getByRole('button', { name: 'Edit layout' }).click()
  const [notes, tickets] = [await place('Notes'), await place('Tickets')]
  assert.ok(notes.y < tickets.y && notes.height > height, `Notes is not where it was put: ${JSON.stringify({ notes, tickets })}`)
  assert.equal(await widget('PRs').count(), 0)
  assert.equal(await widget('Monitors').count(), 1)
  await page.getByTestId('titlebar').getByRole('button', { name: 'Done' }).click()
})

test('reopen a past agent: find it in Past, read what it did, and carry on with it', async () => {
  await nav('session')
  const agents = page.getByRole('complementary', { name: 'Agents' })
  await agents.getByRole('button', { name: /^Past/ }).click()
  await agents.getByRole('button', { name: /login-retry/ }).click()
  const past = page.getByRole('region', { name: 'Past session' })
  await past.getByRole('log').getByText('Done: it retries twice.').waitFor()
  await past.getByRole('button', { name: 'Reopen', exact: true }).click()
  await past.waitFor({ state: 'detached' })
  await until('it to resume', () => w.calls('claude-calls').some(c => c.args.includes('--resume') && c.args.includes('s-past')))
  await page.getByRole('region', { name: 'Session', exact: true }).getByRole('button', { name: 'Stop agent', exact: true }).waitFor()
})

test('change a setting: pick another model, and New agent starts with it, also after a restart', async () => {
  const offered = async () => {
    await page.keyboard.press('Control+n')
    const dialog = page.getByRole('dialog', { name: 'New agent' })
    const model = dialog.getByRole('combobox', { name: 'Model' })
    await until('New agent to offer it', async () => (await model.inputValue()) === 'sonnet')
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'detached' })
  }
  await nav('settings')
  await page.locator('[data-section=newAgent]').click()
  const model = page.locator('[data-setting="newAgent.task.model"]').getByRole('combobox', { name: 'Model' })
  assert.notEqual(await model.inputValue(), 'sonnet')
  await model.selectOption('sonnet')
  await until('the setting saved', async () => (await d.get('/v1/settings')).body.sections.flatMap(s => s.rows).find(r => r.key === 'newAgent.task.model')?.value === 'sonnet')
  await offered()
  page = await t.restart()
  await offered()
})

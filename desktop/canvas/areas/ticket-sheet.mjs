import { go, PENDING, counts } from '../world.mjs'
import { HOME, addAgents, agent, approved, day, ended, fail, gh, hour, min, ok, patch, said, ticketsWorld, withTickets } from './tickets-data.mjs'

const at = n => go({ screen: 'tickets', id: `ENG-${n}` })
const SHEET = 'aside.ticket-sheet'
const role = r => `.ticket-role[data-role=${r}]`
const AGENTS = 'section[aria-label=Agents]'
const PR = '.ticket-side > section:nth-child(2)'
const CODE = ['screens/ticket-sheet.tsx', 'screens/ticket-trail.ts']

const DESCRIPTION = `As a customer, I want to see why an order was refunded, so that I don't have to ask support.

## Requirements

- Show the refund reason under the order's state on \`/orders/{id}\`
- Use the reason support picked, or **Refunded by request** when there is none
- Leave the order list as it is

## Acceptance criteria

- [x] The reason comes back from \`GET /v1/orders/{id}\`
- [ ] A refunded order shows its reason
- [ ] A partial refund shows the reason and the amount
- [ ] An order with no refund looks the same as before`
const LINKS = [
  { how: 'blocks', key: 'ENG-436', title: 'Let admins export the audit log', url: 'https://acme.atlassian.net/browse/ENG-436', status: 'To do', isDone: false },
  { how: 'relates to', key: 'ENG-374', title: 'Store the refund reason support picks', url: 'https://acme.atlassian.net/browse/ENG-374', status: 'Done', isDone: true },
]
const COMMENTS = [
  { id: 'c1', by: 'amy', at: hour(4), body: 'Support has nine reasons today. The list is in `refund_reasons`, and two of them are **internal only**, so please leave those out.' },
  { id: 'c2', by: 'sam', at: day(2), body: 'The API part is merged. Only the page is left.' },
]
const OTHERS = {
  'ENG-412': { description: `As a shopper, I want a failed checkout to be tried again, so that a short outage doesn't lose my order.

## Requirements

- Retry up to three times, waiting 1, 2 and 4 seconds
- Don't retry a card the bank declined

## Acceptance criteria

- [x] A timeout from the payment service is retried
- [ ] A declined card fails at once
- [ ] Each retry is logged with its attempt number`, components: ['Checkout'], labels: ['reliability'], reporter: 'sam', links: [{ how: 'is blocked by', key: 'ENG-389', title: 'Set the session cookie path', url: 'https://acme.atlassian.net/browse/ENG-389', status: 'Done', isDone: true }], comments: [{ id: 'd1', by: 'sam', at: hour(6), body: 'We lost 40 orders in the outage on Tuesday.' }], commentCount: 1 },
  'ENG-420': { description: `Some tenants get 2,000 webhooks in a second, and their servers block us.

## Requirements

- Send at most 50 events a second to each tenant
- Queue the rest, and keep their order

## Acceptance criteria

- [ ] 200 events for one tenant take four seconds
- [ ] One busy tenant doesn't slow the others`, components: ['Webhooks'], labels: ['limits'], reporter: 'amy', links: [{ how: 'relates to', key: 'ENG-437', title: 'Webhook retries ignore the Retry-After header', url: 'https://acme.atlassian.net/browse/ENG-437', status: 'To do', isDone: false }], comments: [], commentCount: 0 },
  'ENG-398': { description: `Invoices with many lines are off by a cent or two, because each line is rounded before the sum.

## Steps

1. Make an invoice with 3 lines of $0.335
2. Open its PDF

The total says $1.02. It should say $1.01.`, components: ['Invoices'], labels: ['finance'], reporter: 'amy', links: [], comments: [{ id: 'e1', by: 'amy', at: day(1), body: 'Finance needs this before the December invoices go out.' }], commentCount: 1 },
}
const textOf = ({ path }) => { const other = OTHERS[path.split('/')[3]]; return other ? details(other) : details() }
const details = (o = {}) => ok({ details: { description: DESCRIPTION, components: ['Orders'], labels: ['refunds', 'customer-facing'], reporter: 'amy', links: LINKS, comments: COMMENTS, commentCount: 2, ...o }, err: null })

const reviewer = o => agent({ id: 's-review', title: 'ENG-430: Show the refund reason on the order page', repo: 'web', branch: 'ENG-430-refund-reason', role: 'reviewer', tickets: ['ENG-430'], state: 'working', stateSince: min(3), since: min(8), prompt: '/dominus:review ENG-430', recap: 'Reading the diff. One finding so far: the amount isn’t rounded for partial refunds.', ...o })
const worker = o => agent({ id: 's-work', title: 'ENG-430: Show the refund reason on the order page', repo: 'web', branch: 'ENG-430-refund-reason', role: 'worker', tickets: ['ENG-430'], state: 'working', stateSince: min(6), since: min(22), prompt: '/dominus:ticket-work ENG-430', recap: 'Adding the refund reason under the order’s state. Next: the partial refund case, then the tests.', ...o })
const tester = o => agent({ id: 's-test', title: 'ENG-430: Show the refund reason on the order page', repo: 'web', branch: 'ENG-430-refund-reason', role: 'tester', tickets: ['ENG-430'], state: 'idle', stateSince: min(2), since: min(9), prompt: '/dominus:test ENG-430', ...o })
const on = (w, o) => withTickets(w, list => patch(list, 'ENG-430', { column: '1', ...o }))
const PAST = { branch: 'ENG-430-refund-reason' }
const TOAST = { crop: '[data-testid=toast]', pad: 14 }
const refusal = (id, title, when, message, name = 'worker') => ({ id, title, when, ...TOAST, replies: { 'POST /v1/tickets/*/agents': said(false, message) }, act: t => start(t, name) })
const start = (t, name) => t.button(`Start ${name}`, { exact: true }).click()
const detailsOf = (t, name) => t.button(`Add details for the ${name}`).click()

const environment = (id, name, url, secrets = 1) => ({ id, name, instructions: '', variables: [{ name: 'URL', isSecret: false, value: url }, { name: 'USERNAME', isSecret: false, value: 'tester' }, ...Array.from({ length: secrets }, (_, i) => ({ name: i ? `KEY_${i}` : 'PASSWORD', isSecret: true }))] })
const ENVS = { environments: [environment('e-qa', 'QA', 'https://qa.acme.dev'), environment('e-staging', 'Staging', 'https://staging.acme.dev', 2), environment('e-local', 'Local', 'http://localhost:5173', 0)], store: 'keyring', hasKeyring: true }
const withEnvs = { 'GET /v1/environments': ok(ENVS) }
const openEnvs = t => t.button('Add an environment').click()
const pickQa = async t => { await openEnvs(t); await t.button(/^QA/).click() }
const newEnv = async t => {
  await openEnvs(t)
  await t.page.getByLabel('Name', { exact: true }).fill('QA')
  await t.page.getByLabel('URL').fill('qa.acme.dev')
}
const blur = t => t.page.evaluate(() => document.activeElement?.blur())
const pr = (o, n = 238) => w => on(w, { column: '2', pr: gh('web', n, 'Show the refund reason on the order page', o) })

export default {
  id: 'ticket-sheet', name: 'Tickets: ticket sheet', prefix: 'TktSheet', hash: at(430),
  world: w => { ticketsWorld(w); w.replies['GET /v1/tickets/*/details'] = textOf; w.replies['GET /v1/tickets/*/context'] = ok({ max: 2000, chips: [] }) },
  sections: [
    {
      id: 'ticket', title: 'The ticket', about: 'Click a card on the board to open its ticket over the board. Its text from Jira is on the left, and its agents, pull request and facts are on the right.', code: CODE,
      boards: [
        { id: 'Fresh', title: 'A ticket nobody has started', when: 'You opened a ticket that has no agents and no pull request yet.' },
        { id: 'Long', title: 'More comments than shown', when: 'The ticket has a long title and is moving to another column. Dominus reads the newest comments and counts the rest.', clip: SHEET, world: w => withTickets(w, list => patch(list, 'ENG-430', { title: 'Show the refund reason, the amount and the date on the order page for full, partial and repeated refunds in every country', isMoving: true })), replies: { 'GET /v1/tickets/*/details': details({ description: DESCRIPTION.split('\n\n')[0], commentCount: 34, links: LINKS.slice(0, 1) }) } },
        { id: 'No-Text', title: 'No description or comments', when: 'Jira has nothing for this ticket but its title.', clip: SHEET, replies: { 'GET /v1/tickets/*/details': details({ description: '', links: [], comments: [], commentCount: 0, labels: [], components: [] }) } },
        { id: 'Comments-Unread', title: 'Comments could not be read', when: 'Jira sent the description but not the comments.', clip: '.ticket-text', replies: { 'GET /v1/tickets/*/details': details({ comments: null, commentCount: 0 }) } },
        { id: 'Loading', title: 'Reading the ticket', when: 'The card is open and Jira has not sent the text yet.', clip: SHEET, replies: { 'GET /v1/tickets/*/details': PENDING } },
        { id: 'Unreadable', title: 'The text could not be read', when: 'Jira did not answer. The agents can still be started.', clip: SHEET, replies: { 'GET /v1/tickets/*/details': ok({ details: null, err: "Jira didn't answer on /ex/jira/4f1c/rest/api/3/issue/ENG-430: timed out after 10 s" }) } },
        { id: 'Ticket-Gone', title: 'The ticket left the board', when: 'The ticket was moved out of the sprint while it was open.', replies: { 'GET /v1/tickets/*/details': fail(404, "That ticket isn't on your board.") } },
        { id: 'Link-Refused', title: 'Jira did not open: toast', when: 'You pressed Jira and the system could not open a browser.', ...TOAST, world: w => { w.open.url = 'Failed to open path' }, act: t => t.button(/^Jira/).click() },
      ],
    },
    {
      id: 'agents', title: 'Its agents', about: 'A ticket can have a worker, a reviewer and a tester. The next one to start has the filled button.', code: [...CODE, 'screens/ticket-pr.tsx'],
      boards: [
        { id: 'Starting', title: 'Starting the worker', when: 'You pressed Start on the Worker and Claude has not started yet.', clip: AGENTS, replies: { 'POST /v1/tickets/*/agents': PENDING }, act: t => start(t, 'worker') },
        { id: 'Started', title: 'Worker started: toast', when: 'The worker runs in the background.', act: async t => {
          t.reply('POST /v1/tickets/*/agents', async () => {
            const w = t.w
            w.snapshot.agents.push(worker({ state: 'working', stateSince: min(0), since: min(0), recap: '', branch: '' })); w.snapshot.counts = counts(w.snapshot.agents)
            on(w, { agents: { work: 's-work', review: null, test: null } }); t.reply('GET /v1/tickets', w.replies['GET /v1/tickets'])
            await t.snapshot()
            return said(true, '✻ Started a worker on ENG-430 · it’s in Dominus as a background agent')
          })
          await start(t, 'worker')
        } },
        { id: 'Start-Refused', title: 'Worker not started: toast', when: 'The Dominus plugin for Claude Code is missing.', replies: { 'POST /v1/tickets/*/agents': said(false, "the dominus Claude Code plugin isn't installed: run ~/.local/share/dominus/current/install.sh") }, act: t => start(t, 'worker') },
        { ...refusal('Start-Already', 'Refused, one is running', 'Somebody started a worker from another window.', ''), replies: { 'POST /v1/tickets/*/agents': fail(409, 'This ticket has a worker agent already.') } },
        { ...refusal('Start-Just-Started', 'Refused, one just started', 'The worker started a moment ago and is not in the list yet.', ''), replies: { 'POST /v1/tickets/*/agents': fail(409, "That ticket's worker was just started: it shows here in a few seconds.") } },
        { ...refusal('Start-Under-Way', 'One is being started', 'An automation is starting a worker on the same ticket right now.', ''), replies: { 'POST /v1/tickets/*/agents': said(true, 'Starting a worker on ENG-430…') } },
        refusal('Start-No-Skill', 'Refused, the skill is gone', 'Settings names a skill that is not installed any more.', "ENG-430: the worker didn't start. Its skill docify:ticket-work isn't installed any more. Install it again, or pick another in Settings"),
        refusal('Start-No-Branch', 'Refused, no branch to start in', 'The sandboxed reviewer would start in Dominus itself.', "ENG-430: a sandboxed reviewer can't start in Dominus itself, and Dominus has no branch for ENG-430 to start it in. Start a worker on it first", 'reviewer'),
        refusal('Start-No-Me', 'Refused, Jira does not know you', 'Jira did not say who you are, so the ticket cannot be assigned.', "Couldn't ask Jira who you are: HTTP 401 on /ex/jira/4f1c/rest/api/3/myself"),
        refusal('Start-No-Sandbox', 'Refused, the sandbox is not ready', 'The agent should run in the sandbox, and its tools are missing.', "A sandboxed agent can't start: the sandbox needs bubblewrap, socat, which aren't installed. Run ~/.local/share/dominus/current/install.sh in a terminal to install them (sudo), or turn off Run in the sandbox."),
        refusal('Start-Untrusted', 'Held, the repo is not trusted', 'Claude has not been told to trust the folder yet.', `Claude doesn't trust ~/projects/web yet. Trust it on the Board to start ENG-430 worker: Show the refund reason on the order page`),
        refusal('Start-No-Claude', 'Refused, Claude is not there', 'The claude command could not be run.', "ENG-430: the agent didn't start: spawn claude ENOENT"),
        { id: 'Working', title: 'Worker busy', when: 'The worker is building the ticket. Its last words are on the card.', clip: SHEET, hash: at(420) },
        { id: 'Needs-You', title: 'Worker needs you', when: 'The worker waits for your answer, so its card and button turn orange.', clip: SHEET, hash: at(412) },
        { id: 'All-Three', title: 'Done, busy and stopped', when: 'The worker is done, the reviewer is busy and you stopped the tester.', clip: AGENTS, world: w => { addAgents(w, worker({ state: 'done', stateSince: min(19), recap: 'The refund reason shows on the order page, with tests. Committed on the branch.' }), reviewer(), tester({ isStopped: true, recap: 'The app is up and I signed in. Next: a refunded order.' })); on(w, { agents: { work: 's-work', review: 's-review', test: 's-test' } }) } },
        { id: 'Idle', title: 'Worker idle', when: 'You told the worker to wait. Your own words are not shown on the card.', clip: AGENTS, world: w => { addAgents(w, worker({ state: 'idle', stateSince: hour(1), recap: '', last: { who: 'you', text: 'Wait for the list of reasons.' } })); on(w, { agents: { work: 's-work', review: null, test: null } }) } },
        { id: 'Ended', title: 'Finished, closed and failed', when: 'All three agents have ended. Each can be reopened or started fresh.', clip: AGENTS, world: w => on(w, { ended: { work: ended('finished', hour(20), PAST), review: ended('closed', hour(3), PAST), test: ended('failed', min(48), PAST) } }) },
        { id: 'Worktree-Gone', title: 'Cannot be reopened here', when: 'The worker’s worktree was deleted, and the reviewer is not in History any more.', clip: AGENTS, world: w => on(w, { ended: { work: ended('finished', day(6), { ...PAST, hasFolder: false }), review: { id: '', how: 'closed', at: 0, branch: '', hasFolder: false } } }) },
        { id: 'Reopened', title: 'Worker reopened: toast', when: 'You pressed Reopen and the old session started again.', world: w => on(w, { ended: { work: ended('finished', hour(20), PAST) } }), replies: { 'POST /v1/tickets/*/agents/*/reopen': ok({ isOk: true, tone: 'ok', message: `Reopened ENG-430: Show the refund reason on the order page in ${HOME}/web/.claude/worktrees/ENG-430-refund-reason` }) }, act: async t => {
          await t.button('Reopen').click()
        } },
        { id: 'Reopening', title: 'Reopening the worker', when: 'You pressed Reopen and the session has not started yet.', clip: AGENTS, world: w => on(w, { ended: { work: ended('finished', hour(20), PAST) } }), replies: { 'POST /v1/tickets/*/agents/*/reopen': PENDING }, act: t => t.button('Reopen').click() },
        { id: 'Reopen-Refused', title: 'Not reopened', when: 'Claude could not resume the old session.', ...TOAST, world: w => on(w, { ended: { work: ended('finished', hour(20), PAST) } }), replies: { 'POST /v1/tickets/*/agents/*/reopen': said(false, "Couldn't reopen ENG-430: Show the refund reason on the order page: spawn claude ENOENT") }, act: t => t.button('Reopen').click() },
        { id: 'Reopen-Gone', title: 'Not reopened, no history', when: 'The agent was cleared from History after the sheet was drawn.', ...TOAST, world: w => on(w, { ended: { work: ended('finished', hour(20), PAST) } }), replies: { 'POST /v1/tickets/*/agents/*/reopen': fail(404, "That agent isn't in History.") }, act: t => t.button('Reopen').click() },
        { id: 'Reopen-No-Folder', title: 'Not reopened, no folder', when: 'The worktree was deleted after the sheet was drawn.', ...TOAST, world: w => on(w, { ended: { work: ended('finished', hour(20), PAST) } }), replies: { 'POST /v1/tickets/*/agents/*/reopen': fail(409, `Its folder ${HOME}/web/.claude/worktrees/ENG-430-refund-reason is gone, so it can't reopen there. Reopen in new worktree makes a fresh one.`) }, act: t => t.button('Reopen').click() },
        { id: 'Rule-Failed', title: 'An automation could not start it', when: 'An automation tried to start the worker when the ticket changed column, and it failed.', clip: AGENTS, world: w => on(w, { startFailed: { role: 'work', message: "ENG-430: the worker didn't start. Its skill docify:ticket-work isn't installed any more. Install it again, or pick another in Settings", at: min(9) } }) },
      ],
    },
    {
      id: 'options', title: 'Before you start one', about: 'Each agent can get a note from you. The reviewer and the tester can also be told to report only, without fixing anything.', code: ['screens/ticket-sheet.tsx', 'dictation/promptbox.tsx'],
      boards: [
        { id: 'Details', title: 'A note for the worker', when: 'You pressed Add details on the Worker and wrote what the ticket leaves out.', act: async t => { await detailsOf(t, 'worker'); await t.page.locator('#context-work').fill('Amy’s list of reasons is in refund_reasons. Skip the two internal ones.') } },
        { id: 'Details-Empty', title: 'The note box, still empty', when: 'You pressed Add details on the Reviewer. The worker’s session can be added with one button.', clip: role('review'), world: w => on(w, { ended: { work: ended('finished', hour(1), PAST) } }), replies: { 'GET /v1/tickets/*/context': ok({ max: 2000, chips: [{ id: 'worker-session', label: "Worker's session", text: 'The worker\'s Claude session transcript is /home/dev/.claude/projects/web/s-work.jsonl. Read it to see what the worker did, what it decided and what it left undone.' }] }) }, act: t => detailsOf(t, 'reviewer') },
        { id: 'Details-Chip', title: 'Reviewer with options', when: 'Fixes are off, and the worker’s session was added to the note with its button.', clip: role('review'), world: w => on(w, { ended: { work: ended('finished', hour(1), PAST) } }), replies: { 'GET /v1/tickets/*/context': ok({ max: 2000, chips: [{ id: 'worker-session', label: "Worker's session", text: 'The worker\'s Claude session transcript is /home/dev/.claude/projects/web/s-work.jsonl. Read it to see what the worker did, what it decided and what it left undone.' }] }) }, act: async t => {
          await t.page.getByRole('switch', { name: 'Reviewer may fix' }).click(); await detailsOf(t, 'reviewer'); await t.page.locator('#context-review').fill('Look at the rounding first.'); await t.button("+ Worker's session").click(); await blur(t)
        } },
      ],
    },
    {
      id: 'environment', title: 'Where the tester tests', about: 'Give the tester an environment, so it knows which site to open and how to sign in. Environments are kept in Settings.', code: ['screens/environments.tsx', 'screens/environment-model.ts'],
      replies: withEnvs,
      boards: [
        { id: 'Env-List', title: 'Pick an environment', when: 'You pressed Add an environment and have some saved.', act: openEnvs },
        { id: 'Env-None-Found', title: 'No environment has that name', when: 'Nothing in the list has the words you typed.', clip: role('test'), act: async t => { await openEnvs(t); await t.page.getByLabel('Find an environment').fill('prod') } },
        { id: 'Env-Picked', title: 'Environment picked', when: 'The tester will test on QA.', clip: role('test'), act: async t => { await pickQa(t); await blur(t) } },
        { id: 'Env-Change', title: 'Change the environment', when: 'You clicked the picked environment, and the list opens again.', clip: role('test'), act: async t => { await pickQa(t); await t.button(/^Change the environment/).click() } },
        { id: 'Env-Outside', title: 'Picked, outside the sandbox', when: 'Testers run in the sandbox, and one with an environment has to leave it.', clip: role('test'), world: w => { w.setting('sandbox.agents', 'each'); w.setting('tickets.sandbox', true) }, act: async t => { await pickQa(t); await blur(t) } },
        { id: 'Env-Off', title: 'Environments not available', when: 'Settings runs every agent in the sandbox, where environments do not work yet.', clip: role('test'), world: w => w.setting('sandbox.agents', 'all') },
        { id: 'Env-Unread', title: 'Environments could not be read', when: 'The file with your environments is damaged, so the tester has no button for them.', replies: { 'GET /v1/environments': fail(500, 'Something went wrong') } },
        { id: 'Env-First', title: 'A first environment', when: 'You have none yet, so the form opens at once. Save waits for a name.', clip: role('test'), replies: { 'GET /v1/environments': ok({ ...ENVS, environments: [] }) }, act: openEnvs },
        { id: 'Env-New', title: 'New environment with a login', when: 'You pressed Add a login, which shows the last two fields.', clip: role('test'), replies: { 'GET /v1/environments': ok({ ...ENVS, environments: [] }) }, act: async t => { await newEnv(t); await t.button('Add a login').click(); await t.page.getByLabel('Username').fill('tester'); await t.page.getByLabel('Password, saved as a secret').fill('made-up-1') } },
        { id: 'Env-Saving', title: 'Saving the environment', when: 'You pressed Save.', clip: role('test'), replies: { 'GET /v1/environments': ok({ ...ENVS, environments: [] }), 'POST /v1/environments': PENDING }, act: async t => { await newEnv(t); await t.button('Save').click() } },
        { id: 'Env-Refused', title: 'Name already used: toast', when: 'You tried to save a second environment called QA.', replies: { 'POST /v1/environments': fail(422, 'You already have an environment called QA.', [{ field: 'name', message: 'You already have an environment called QA.' }]) }, act: async t => { await openEnvs(t); await t.button('+ New environment').click(); await t.page.getByLabel('Name', { exact: true }).fill('QA'); await t.page.getByLabel('URL').fill('qa.acme.dev'); await t.button('Save').click() } },
        { id: 'Env-Short', title: 'Refused, password too short', when: 'A short password would be hard to hide in logs.', ...TOAST, replies: { 'GET /v1/environments': ok({ ...ENVS, environments: [] }), 'POST /v1/environments': fail(422, "PASSWORD needs at least 4 characters, or Dominus can't hide it.", [{ field: 'variables[0]', message: "PASSWORD needs at least 4 characters, or Dominus can't hide it." }]) }, act: async t => { await newEnv(t); await t.button('Save').click() } },
        { id: 'Env-Space', title: 'Refused, space around the password', when: 'The password starts or ends with a space.', ...TOAST, replies: { 'GET /v1/environments': ok({ ...ENVS, environments: [] }), 'POST /v1/environments': fail(422, 'PASSWORD starts or ends with a space. Remove it.', [{ field: 'variables[0]', message: 'PASSWORD starts or ends with a space. Remove it.' }]) }, act: async t => { await newEnv(t); await t.button('Save').click() } },
        { id: 'Env-Quotes', title: 'Refused, quotes in the password', when: 'The password has a single quote, a double quote and a backtick.', ...TOAST, replies: { 'GET /v1/environments': ok({ ...ENVS, environments: [] }), 'POST /v1/environments': fail(422, "PASSWORD can't hold all three kinds of quote.", [{ field: 'variables[0]', message: "PASSWORD can't hold all three kinds of quote." }]) }, act: async t => { await newEnv(t); await t.button('Save').click() } },
        { id: 'Env-Long', title: 'Refused, value too long', when: 'You pasted a very long address.', ...TOAST, replies: { 'GET /v1/environments': ok({ ...ENVS, environments: [] }), 'POST /v1/environments': fail(422, 'URL is too long: at most 8192 characters.', [{ field: 'variables[0]', message: 'URL is too long: at most 8192 characters.' }]) }, act: async t => { await newEnv(t); await t.button('Save').click() } },
        { id: 'Env-Full', title: 'Refused, too many environments', when: 'You already have 100 environments.', ...TOAST, replies: { 'GET /v1/environments': ok({ ...ENVS, environments: [] }), 'POST /v1/environments': fail(422, 'You can have at most 100 environments.', [{ field: 'variables[0]', message: 'You can have at most 100 environments.' }]) }, act: async t => { await newEnv(t); await t.button('Save').click() } },
        { ...refusal('Env-Gone', 'Tester refused, environment gone', 'The environment was deleted in Settings after you picked it.', 'That environment is gone.', 'tester'), act: async t => { await pickQa(t); await start(t, 'tester') } },
        { ...refusal('Env-Locked', 'Tester refused, password not readable', 'The system keyring is locked.', "ENG-430: couldn't read PASSWORD of QA. Unlock your keyring, or enter it again in Settings › Environments", 'tester'), act: async t => { await pickQa(t); await start(t, 'tester') } },
        { ...refusal('Env-Not-Written', 'Tester refused, environment not ready', 'The file the tester reads could not be written.', "ENG-430: couldn't prepare the environment: ENOSPC: no space left on device, write", 'tester'), act: async t => { await pickQa(t); await start(t, 'tester') } },
      ],
    },
    {
      id: 'pr', title: 'Its pull request', about: 'When an agent opens a pull request for the ticket, its checks, reviews, branch and monitors show under the agents.', code: ['screens/ticket-pr.tsx', 'screens/ticket-trail.ts'],
      boards: [
        { id: 'PR-Merge-Request', title: 'A GitLab merge request', when: 'The checks passed, and it waits for two approvals. A reviewer is at work.', hash: at(398) },
        { id: 'PR-Checks', title: 'Checks running, with a monitor', when: 'The pipeline runs and a babysitter watches the pull request.', clip: PR, hash: at(412) },
        { id: 'PR-Pending', title: 'Checks waiting to start', when: 'The host has the pull request but has not started its checks. A pipeline watch waits for them.', clip: PR, world: pr({ pipeline: { state: 'pending', job: '', done: 0, total: 0 }, monitors: [{ key: 'm3', kind: 'pipe', state: 'watching' }] }) },
        { id: 'PR-Failed', title: 'A check failed, branch behind', when: 'The lint job failed, main has moved on and the babysitter needs you.', clip: PR, world: pr({ pipeline: { state: 'failed', job: 'lint', done: 11, total: 12 }, reviews: approved('sam'), behind: 3, monitors: [{ key: 'a-mon-231:b1', kind: 'pr', state: 'action' }, { key: 'm2', kind: 'logs', state: 'watching' }] }) },
        { id: 'PR-Conflicts', title: 'Changes asked, with conflicts', when: 'A reviewer asked for changes, a manual job waits and the branch conflicts with main.', clip: PR, world: pr({ pipeline: { state: 'manual', job: 'deploy preview', done: 8, total: 9 }, reviews: { ...approved(), changes: true }, hasConflict: true }) },
        { id: 'PR-Draft', title: 'Draft', when: 'The pull request is a draft with no checks and no approvals needed.', clip: PR, world: pr({ isDraft: true, pipeline: { state: 'none', job: '', done: 0, total: 0 }, reviews: { ...approved(), required: 0 } }) },
        { id: 'PR-Canceled', title: 'Checks canceled, approved by two', when: 'Somebody canceled the checks. No approval is required, and the host does not say how far behind the branch is.', clip: PR, world: pr({ pipeline: { state: 'canceled', job: '', done: 3, total: 12 }, reviews: { ...approved('amy', 'sam'), required: 0 }, behind: 0 }) },
        { id: 'PR-Not-Live', title: 'Open, without its state', when: 'The host has not listed this pull request, so its checks and reviews are not known.', clip: PR, world: pr({ isLive: false }) },
        { id: 'PR-Merged', title: 'Merged', when: 'The pull request was merged, so only its link is left.', clip: PR, world: pr({ state: 'merged', isLive: false }) },
        { id: 'PR-Closed', title: 'Closed without a merge', when: 'Somebody closed the pull request.', clip: PR, world: pr({ state: 'closed', isLive: false }) },
      ],
    },
    {
      id: 'narrow', title: 'Narrow windows', about: 'Below 640 pixels the two columns stack, with the agents above the text.', code: CODE,
      boards: [
        { id: 'Narrow', title: 'Smallest main window', when: 'You made the main window as small as it goes. Both columns still fit.', size: [960, 600] },
        { id: 'Pop-Narrow', title: 'Own window, stacked', when: 'You opened the ticket in a narrow Tickets window.', size: [520, 900], hash: 'pop/page/tickets', act: async t => { await t.page.locator('[data-ticket=ENG-430]').click(); await blur(t) } },
      ],
    },
  ],
}

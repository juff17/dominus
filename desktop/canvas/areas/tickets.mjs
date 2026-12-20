import { go, PENDING } from '../world.mjs'
import { DOWN, SPRINT, addAgents, agent, approved, ended, fail, free, gh, gl, hour, min, ok, patch, running, said, show, ticket, tickets, ticketsWorld, view } from './tickets-data.mjs'

const CODE = ['screens/tickets.tsx']
const card = key => `[data-ticket=${key}]`
const column = (t, lane, name) => t.page.getByRole('region', { name: lane }).getByRole('group', { name, exact: true })
async function dragTo(t, key, lane, name) {
  const from = await t.page.locator(card(key)).boundingBox()
  const to = await column(t, lane, name).boundingBox()
  await t.page.mouse.move(from.x + 60, from.y + 20)
  await t.page.mouse.down()
  await t.page.mouse.move(from.x + 90, from.y + 30, { steps: 3 })
  const x = to.x + to.width / 2, y = to.y + Math.min(to.height - 12, 60)
  await t.page.mouse.move(x, y, { steps: 8 })
  await t.page.mouse.move(x + 4, y + 2, { steps: 4 })
  await t.settle(120)
}
const drop = async (t, key, lane, name) => {
  await dragTo(t, key, lane, name)
  await t.page.mouse.up()
  await t.settle(250)
}
const TOAST = { crop: '[data-testid=toast]', pad: 14 }
const more = t => t.button('More actions').click()
const picker = async t => {
  await more(t)
  await t.page.getByRole('menuitem', { name: /Choose/ }).click()
  await t.settle(200)
}
const BOARDS = { boards: [['42', 'Payments', 'ENG'], ['51', 'Web platform', 'WEB'], ['57', 'Infrastructure', 'INF'], ['63', 'Design requests', 'DES'], ['70', 'Support escalations', 'SUP']].map(([id, name, project]) => ({ id, name, project })) }
const refused = message => ({ 'POST /v1/tickets/*/move': said(false, message) })
const moveReview = t => drop(t, 'ENG-430', 'Mine', 'In review')
const worker = (id, n, state, o = {}) => agent({ id, title: `ENG-${n}`, role: 'worker', state, tickets: [`ENG-${n}`], ...o })
const NO_KEYS = { JIRA_SITE: false, JIRA_EMAIL: false, JIRA_API_TOKEN: false, JIRA_TOKEN_KIND: false }
const setup = (w, o, rest = {}) => show(w, { board: null, tickets: [], fetchedAt: 0, me: null, fetch: { state: 'idle', at: 0 }, missing: ['board'], ...rest, setup: { ...view().setup, board: '', boardName: '', ...o } })
const DIALOG = '[role=dialog]'

export default {
  id: 'tickets', name: 'Tickets: board', prefix: 'Tkt', hash: go({ screen: 'tickets' }), world: ticketsWorld,
  sections: [
    {
      id: 'board', title: 'The board', about: 'Your Jira board for the running sprint, with the tickets nobody has and the ones assigned to you. Open Tickets in the sidebar to get here.', code: CODE,
      boards: [
        { id: 'Board', title: 'Board in the middle of a sprint', when: 'Jira answered and the sprint has tickets in every column.' },
        { id: 'Cards-Agents', title: 'Cards by what their agent does', when: 'Each ticket has an agent, or had one that ended. A card whose agent needs you gets an orange border.', crop: 'section[aria-label=Mine]', pad: 10,
          world: w => {
            addAgents(w, worker('c-done', 441, 'done'), worker('c-idle', 442, 'idle'))
            show(w, { tickets: [
              ticket(430, 'Show the refund reason on the order page', '0', { priority: 'High', parent: 'Refunds', points: 3 }),
              ticket(431, 'Warn before an API key expires', '0', { parent: 'API keys', startFailed: { role: 'work', message: "ENG-431: a sandboxed worker can't start in Dominus itself, and Dominus has no branch for ENG-431 to start it in. Start a worker on it first", at: min(9) } }),
              ticket(412, 'Retry failed checkouts with backoff', '1', { agents: { work: 'a-checkout' } }), ticket(420, 'Rate limit the webhook sender', '1', { agents: { work: 'a-limits' } }), ticket(398, 'Round invoices once, at the end', '1', { type: 'bug', agents: { review: 'a-review' } }),
              ticket(441, 'Log out other devices', '1', { agents: { work: 'c-done' } }), ticket(442, 'Move the cron jobs to one queue', '1', { agents: { work: 'c-idle' } }),
              ticket(443, 'Show the next invoice date', '2', { ended: { work: ended('finished', hour(5)) } }), ticket(444, 'Trim spaces in coupon codes', '2', { ended: { review: ended('closed', hour(7)) } }), ticket(445, 'Sign in with a passkey', '2', { ended: { test: ended('failed', hour(2)) } }),
            ] })
          } },
        { id: 'Cards-PRs', title: 'Cards by the state of their PR', when: 'An agent opened a pull request for each ticket. The line follows its checks, reviews and branch.', crop: 'section[aria-label=Mine]', pad: 10,
          world: w => show(w, { showDone: true, tickets: [
            ticket(451, 'Split the checkout service', '0', { pr: gh('api', 241, 'Draft', { isDraft: true, pipeline: { state: 'none', job: '', done: 0, total: 0 } }) }),
            ticket(452, 'Add a health check for the queue', '0', { pr: gh('api', 242, 'Open', { isLive: false }) }),
            ticket(453, 'Keep the cart after sign-in', '1', { pr: gh('api', 243, 'Pending', { pipeline: { state: 'pending', job: '', done: 0, total: 0 } }) }),
            ticket(454, 'Validate VAT numbers', '1', { pr: gh('api', 244, 'Running', { pipeline: running }) }),
            ticket(455, 'Page the orders endpoint', '1', { pr: gh('api', 245, 'Failed', { pipeline: { state: 'failed', job: 'lint', done: 11, total: 12 } }) }),
            ticket(456, 'Send receipts in the customer’s language', '1', { pr: gl('billing', 131, 'Manual', { pipeline: { state: 'manual', job: 'deploy', done: 8, total: 9 } }) }),
            ticket(457, 'Add an index for order search', '2', { pr: gh('api', 247, 'Waiting') }),
            ticket(458, 'Cache the plan limits', '2', { pr: gh('api', 248, 'Approved', { reviews: approved('sam') }) }),
            ticket(459, 'Let admins change the tax rate', '2', { pr: gh('api', 249, 'Changes', { reviews: { ...approved(), changes: true } }) }),
            ticket(460, 'Rename the legacy price fields', '2', { pr: gh('api', 250, 'Conflicts', { hasConflict: true }) }),
            ticket(461, 'Show stock on the product page', '2', { pr: gh('api', 251, 'Behind', { behind: 3 }) }),
            ticket(462, 'Set the session cookie path', '3', { pr: gh('api', 252, 'Merged', { state: 'merged', isLive: false }) }),
            ticket(463, 'Try the new card reader', '3', { pr: gh('api', 253, 'Closed', { state: 'closed', isLive: false }) }),
          ] }) },
        { id: 'Done-Shown', title: 'Done tickets listed', when: 'Show Done is on in Settings, so the Done column lists its tickets instead of a count.', world: w => show(w, { showDone: true }) },
        { id: 'Many-Columns', title: 'More columns than fit', when: 'The Jira board has eight columns, so the board scrolls sideways.',
          world: w => {
            const names = ['Backlog', 'Ready', 'In progress', 'Code review', 'QA', 'Ready to ship', 'Shipping', 'Done']
            const at = { 0: '1', 1: '2', 2: '3', 3: '7' }
            show(w, { board: { ...view().board, columns: names.map((name, i) => ({ id: String(i), name, phase: i < 2 ? 'todo' : i === 7 ? 'done' : 'doing', statusIds: [String(i)], started: i > 1 && i < 7 })) }, tickets: tickets().map(t => ({ ...t, column: at[t.column] })) })
          } },
        { id: 'Empty', title: 'Sprint with no tickets for you', when: 'The sprint runs, but none of its tickets are yours or unassigned.', world: w => show(w, { tickets: [] }) },
        { id: 'Long', title: 'Long names', when: 'The board, sprint, columns and tickets have long names. One ticket has no priority or epic.',
          world: w => show(w, { board: { ...view().board, name: 'Payments, invoices and refunds for every region', sprint: { ...SPRINT, name: 'Sprint 42: get refunds and invoices ready for the new tax year' }, columns: view().board.columns.map((c, i) => ({ ...c, name: ['Ready for somebody to pick up', 'In progress', 'Waiting for a review from another team', 'Done'][i] })) }, tickets: [
            free(436, 'Let admins export the audit log for one tenant, one person or one project, between two dates, as a CSV or a JSON file', { priority: 'High', parent: 'Audit trail for customers in regulated industries', points: 5 }),
            ticket(471, 'Payment_provider_webhook_signature_verification_fails_for_rotated_keys', '0', { type: 'bug', priority: undefined }),
            ticket(412, 'Retry failed checkouts with backoff, and tell the shopper what is going on while they wait', '1', { agents: { work: 'a-checkout' } }),
            ticket(472, 'Show the tax number', '2', { pr: gh('api', 254, 'Show the tax number', { pipeline: { state: 'failed', job: 'integration tests on the staging database', done: 4, total: 12 } }) }),
          ] }) },
        { id: 'No-Sprint', title: 'No sprint running', when: 'The board has no active sprint, so there is nothing to list.', world: w => show(w, { board: { ...view().board, sprint: null }, tickets: [] }) },
        { id: 'Card-Hover', title: 'Pointer on a card', when: 'The card under the pointer gets a green border.', crop: 'section[aria-label=Unassigned]', pad: 10, hover: true, act: async t => { await t.page.locator(card('ENG-436')).hover(); await t.settle(250) } },
      ],
    },
    {
      id: 'filter', title: 'Filter the board', about: 'Type in the filter to keep the tickets whose key, title, assignee or status has those words.', code: [...CODE, 'screens/ticket-search.ts'],
      boards: [
        { id: 'Filter', title: 'Filtered', when: 'You typed part of a title.', act: async t => { await t.page.getByLabel('Filter tickets').fill('webhook') } },
        { id: 'Filter-None', title: 'No ticket matches', when: 'Nothing on the board has the words you typed.', act: async t => { await t.page.getByLabel('Filter tickets').fill('kubernetes') } },
      ],
    },
    {
      id: 'move', title: 'Move a ticket', about: 'Drag a card to another column to move the ticket in Jira. It only moves within its own row, Mine or Unassigned.', code: ['screens/ticket-moves.ts', ...CODE],
      boards: [
        { id: 'Drag-Over', title: 'Over a column that takes it', when: 'You hold a card over another column in the same row.', hover: true, act: t => dragTo(t, 'ENG-430', 'Mine', 'In progress') },
        { id: 'Drag-Refused', title: 'Over a column that refuses it', when: 'You hold one of your cards over the Unassigned row. No outline appears, and a drop does nothing.', hover: true, act: t => dragTo(t, 'ENG-430', 'Unassigned', 'In progress') },
        { id: 'Moving', title: 'Moving in Jira', when: 'You dropped the card and Jira has not answered yet.', replies: { 'POST /v1/tickets/*/move': PENDING }, act: t => drop(t, 'ENG-430', 'Mine', 'In progress') },
        { id: 'Moved', title: 'Moved: toast', when: 'Jira made the move.', act: async t => {
          t.reply('POST /v1/tickets/*/move', () => {
            const list = tickets(); patch(list, 'ENG-430', { column: '1' }); t.reply('GET /v1/tickets', ok(view({ tickets: list })))
            return said(true, 'Moved ENG-430 to In progress')
          })
          await drop(t, 'ENG-430', 'Mine', 'In progress')
        } },
        { id: 'Move-No-Way', title: 'Refused by the workflow: toast', when: 'The Jira workflow has no step from the old status to the new one. The card goes back.', replies: refused("ENG-430 can't go to In review: Jira's workflow has no way there from its status"), act: moveReview },
        { id: 'Move-Needs-Fields', title: 'Refused, a field is missing', when: 'Jira wants a field filled in on the way to that column.', ...TOAST, replies: refused('ENG-430 can\'t go to In review from here: Jira asks for Resolution, Test notes. Move it in Jira'), act: moveReview },
        { id: 'Move-Denied', title: 'Refused, no permission', when: 'The Jira token may not move tickets, or your account may not.', ...TOAST, replies: refused("ENG-430 wasn't moved: Jira refused (HTTP 403 on /ex/jira/4f1c/rest/api/3/issue/ENG-430/transitions). The token needs write:jira-work, and you need permission to move it"), act: moveReview },
        { id: 'Move-Failed', title: 'Refused, Jira did not answer', when: 'The move timed out.', ...TOAST, replies: refused("ENG-430 wasn't moved: Jira didn't answer on /ex/jira/4f1c/rest/api/3/issue/ENG-430/transitions: timed out after 10 s"), act: moveReview },
        { id: 'Move-Limited', title: 'Refused, too many requests', when: 'Jira asked Dominus to slow down.', ...TOAST, replies: refused("ENG-430 wasn't moved: Jira asked us to wait 30 s"), act: moveReview },
        { id: 'Move-Busy', title: 'Refused, already moving', when: 'Another window is still moving the same ticket.', ...TOAST, replies: refused('ENG-430 is still moving: wait for Jira to answer'), act: moveReview },
        { id: 'Move-No-Column', title: 'Refused, the column is gone', when: 'Somebody changed the Jira board after Dominus read it.', ...TOAST, replies: { 'POST /v1/tickets/*/move': fail(422, 'no such column on the board', [{ field: 'columnId', message: 'no such column on the board' }]) }, act: moveReview },
        { id: 'Move-Gone', title: 'Refused, the ticket is gone', when: 'The ticket left the sprint after the board was drawn.', ...TOAST, replies: { 'POST /v1/tickets/*/move': fail(404, "That ticket isn't on your board.") }, act: moveReview },
      ],
    },
    {
      id: 'refresh', title: 'Read the board again', about: 'The board reads itself when you open it and when the window gets focus. Refresh in the ⋯ menu reads it at once.', code: [...CODE, 'screens/board-refresh.ts', 'screens/moreactions.tsx'],
      boards: [
        { id: 'Menu', title: 'The ⋯ menu', when: 'You pressed the ⋯ button in the header.', act: more },
        { id: 'Refreshing', title: 'Reading again', when: 'A refresh is under way. The old tickets stay until Jira answers.', world: w => show(w, { fetch: { state: 'loading', at: min(2) } }) },
        { id: 'Refresh-Failed', title: 'Jira did not answer, old tickets stay', when: 'The last read failed. The board shows what it read two hours ago.', world: w => show(w, { fetchedAt: hour(2), fetch: { state: 'failed', why: 'failed', err: "Jira didn't answer on /ex/jira/4f1c/rest/agile/1.0/board/42/configuration: timed out after 10 s", at: min(1) } }) },
        { id: 'Refresh-Auth', title: 'Token refused, old tickets stay', when: 'Jira stopped accepting the API token after the board was read.', world: w => show(w, { fetchedAt: hour(5), fetch: { state: 'failed', why: 'auth', err: 'HTTP 401 on /ex/jira/4f1c/rest/api/3/myself', at: min(1) } }) },
        { id: 'Refresh-Limited', title: 'Jira asked us to wait: toast', when: 'Jira had enough requests for now, and you pressed Refresh before the wait was over.', replies: { 'POST /v1/tickets/refresh': ({ path }) => said(path.includes('fresh=false'), path.includes('fresh=false') ? '' : 'Jira asked us to wait: 24 s more') }, world: w => show(w, { fetchedAt: min(6), fetch: { state: 'failed', why: 'limited', err: 'HTTP 429', retryAfter: 30, at: min(0) } }), act: async t => { await more(t); await t.page.getByRole('menuitem', { name: /Refresh/ }).click() } },
        { id: 'Refresh-Toast', title: 'Refresh failed: toast', when: 'You pressed Refresh and Jira did not answer. The same words stay in the banner on the board.', ...TOAST, replies: { 'POST /v1/tickets/refresh': ({ path }) => path.includes('fresh=false') ? said(true, '') : said(false, "Jira didn't answer on /ex/jira/4f1c/rest/agile/1.0/board/42/configuration: timed out after 10 s") }, act: async t => { await more(t); await t.page.getByRole('menuitem', { name: /Refresh/ }).click() } },
        { id: 'Opening', title: 'Opening the screen', when: 'The background service has not answered yet, so there is no header either.', replies: { 'GET /v1/tickets': PENDING } },
        { id: 'Loading', title: 'Reading the board for the first time', when: 'Dominus has no board yet and waits for Jira.', world: w => show(w, { board: null, tickets: [], fetchedAt: 0, fetch: { state: 'loading', at: 0 } }) },
        { id: 'First-Read-Failed', title: 'The first read failed', when: 'Jira did not answer and there is no older board to show.', world: w => show(w, { board: null, tickets: [], fetchedAt: 0, fetch: { state: 'failed', why: 'failed', err: "Jira didn't answer on /_edge/tenant_info: getaddrinfo ENOTFOUND acme.atlassian.net", at: min(1) } }) },
        { id: 'Down', title: 'Dominus cannot read its own service', when: 'The background service does not answer, so the screen has nothing to show.', replies: { 'GET /v1/tickets': DOWN } },
      ],
    },
    {
      id: 'picker', title: 'Pick a board', about: 'Choose another board in the ⋯ menu lists the Jira boards you can see. Typing searches that list first, then Jira.', code: ['screens/boardpicker.tsx'],
      replies: { 'GET /v1/tickets/boards': ok(BOARDS) },
      boards: [
        { id: 'Picker', title: 'Your boards', when: 'You chose another board in the ⋯ menu.', act: picker },
        { id: 'Picker-Loading', title: 'Reading the boards', when: 'Jira has not sent the list yet.', clip: DIALOG, replies: { 'GET /v1/tickets/boards': PENDING }, act: picker },
        { id: 'Picker-Found', title: 'Boards that match', when: 'You typed part of a name.', clip: DIALOG, act: async t => { await picker(t); await t.page.getByLabel('Board name').fill('des') } },
        { id: 'Picker-Looking', title: 'Looking in Jira', when: 'No listed board has that name, so Dominus asks Jira.', clip: DIALOG, act: async t => { await picker(t); t.reply('GET /v1/tickets/boards', PENDING); await t.page.getByLabel('Board name').fill('mobile') } },
        { id: 'Picker-None', title: 'No board has that name', when: 'Jira has no such board either.', clip: DIALOG, act: async t => { await picker(t); t.reply('GET /v1/tickets/boards', ok({ boards: [] })); await t.page.getByLabel('Board name').fill('mobile'); await t.page.getByText("No board's name has that in it.").waitFor() } },
        { id: 'Picker-Search-Failed', title: 'Jira could not be searched', when: 'Your boards were listed, but the search in Jira failed. It keeps saying it is looking.', clip: DIALOG, act: async t => { await picker(t); t.reply('GET /v1/tickets/boards', fail(409, "Jira didn't answer on /ex/jira/4f1c/rest/agile/1.0/board: timed out after 10 s")); await t.page.getByLabel('Board name').fill('mobile'); await t.page.locator('[role=dialog] .banner').waitFor() } },
        { id: 'Picker-Failed', title: 'The boards could not be read', when: 'Jira refused to list the boards.', clip: DIALOG, replies: { 'GET /v1/tickets/boards': fail(409, 'HTTP 403 on /ex/jira/4f1c/rest/agile/1.0/board') }, act: picker },
        { id: 'Pick-Failed', title: 'Board not read: toast', when: 'You picked a board that Jira will not let you read. The picker stays open.', replies: { 'PUT /v1/tickets/board': said(false, 'HTTP 403 on /ex/jira/4f1c/rest/agile/1.0/board/70/configuration') }, act: async t => { await picker(t); await t.page.getByRole('option', { name: /Support/ }).click() } },
        { id: 'Pick-Not-Saved', title: 'Board not saved: toast', when: 'The settings file could not be written.', ...TOAST, replies: { 'PUT /v1/tickets/board': said(false, "Couldn't save the board: ENOSPC: no space left on device, write") }, act: async t => { await picker(t); await t.page.getByRole('option', { name: /Web platform/ }).click() } },
        { id: 'Picked', title: 'Board changed: toast', when: 'You picked Web platform and Dominus read it.', act: async t => {
          await picker(t)
          t.reply('PUT /v1/tickets/board', () => {
            t.reply('GET /v1/tickets', ok(view({ fetchedAt: min(0), fetch: { state: 'idle', at: min(0) }, board: { ...view().board, id: '51', name: 'Web platform', sprint: { ...SPRINT, name: 'Web 18' } }, tickets: [
              { ...free(88, 'Dark mode for the status page', { parent: 'Status page', points: 3 }), key: 'WEB-88' }, { ...ticket(81, 'Keep the filter when you go back', '1', { type: 'bug', parent: 'Search', points: 2 }), key: 'WEB-81' },
            ] })))
            return said(true, 'Board set to Web platform')
          })
          await t.page.getByRole('option', { name: /Web platform/ }).click()
        } },
      ],
    },
    {
      id: 'setup', title: 'Set up Tickets', about: 'Until the Jira login and a board are set, the screen lists what is missing. The login itself is entered in Settings, under Jira.', code: CODE,
      boards: [
        { id: 'Setup-Nothing', title: 'Nothing set up', when: 'You open Tickets for the first time.', world: w => setup(w, { env: NO_KEYS, check: { state: 'idle' } }, { missing: ['JIRA_SITE', 'JIRA_EMAIL', 'JIRA_API_TOKEN', 'board'] }) },
        { id: 'Setup-Check-Again', title: 'Still not set up: toast', when: 'You pressed Check again while the login was still missing.', world: w => setup(w, { env: NO_KEYS, check: { state: 'idle' } }, { missing: ['JIRA_SITE', 'JIRA_EMAIL', 'JIRA_API_TOKEN', 'board'] }), replies: { 'POST /v1/tickets/refresh': said(false, "Tickets isn't set up yet: JIRA_SITE, JIRA_EMAIL, JIRA_API_TOKEN, board missing") }, act: async t => { await t.button('Check again').click() } },
        { id: 'Setup-Partial', title: 'Only the token missing', when: 'The site and the email are set, and the token is not.', clip: 'section[aria-label="Set up Tickets"]', world: w => setup(w, { env: { ...NO_KEYS, JIRA_SITE: true, JIRA_EMAIL: true }, check: { state: 'idle' } }, { missing: ['JIRA_API_TOKEN', 'board'] }) },
        { id: 'Setup-Not-Run', title: 'Login not checked yet', when: 'The login was just set in a file or the environment, and Dominus has not tried it.', clip: 'section[aria-label="Set up Tickets"]', world: w => setup(w, { check: { state: 'idle' } }) },
        { id: 'Setup-Checking', title: 'Checking the login', when: 'The login is set. Dominus is asking Jira who you are and looking for the Atlassian tools.', clip: 'section[aria-label="Set up Tickets"]', world: w => setup(w, { mcp: null, check: { state: 'running' } }) },
        { id: 'Setup-Refused', title: 'Token refused', when: 'Jira does not accept the API token.', clip: 'section[aria-label="Set up Tickets"]', world: w => setup(w, { check: { state: 'failed', why: 'auth', err: 'HTTP 401 on /ex/jira/4f1c/rest/api/3/myself' } }) },
        { id: 'Setup-Unreachable', title: 'Jira out of reach', when: 'The site does not answer, or its address is wrong.', clip: 'section[aria-label="Set up Tickets"]', world: w => setup(w, { check: { state: 'failed', why: 'failed', err: "Jira didn't answer on /_edge/tenant_info: getaddrinfo ENOTFOUND acmee.atlassian.net" } }) },
        { id: 'Setup-Board', title: 'Login works, no board chosen', when: 'Only the board is left to pick. Agents cannot reach Jira, since the Atlassian tools are not installed.', world: w => setup(w, { mcp: false }) },
      ],
    },
    {
      id: 'narrow', title: 'Narrow windows', about: 'The main window goes down to 960 pixels wide. In its own window, Tickets can be narrower still.', code: CODE,
      boards: [
        { id: 'Narrow', title: 'Smallest main window', when: 'You made the main window as small as it goes.', size: [960, 600] },
        { id: 'Pop-Narrow', title: 'Own window, at its narrowest', when: 'You opened Tickets in its own window and made it narrow.', size: [420, 640], hash: 'pop/page/tickets' },
      ],
    },
  ],
}

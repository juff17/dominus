import { PENDING, fail, go, ok } from '../world.mjs'
import { addStopped, busy, quiet, tickets, ticketList, todoList } from './shell-data.mjs'

const dialog = '[role=dialog][aria-label="Search or run"]'
const toast = '[data-testid=toast]'
const opens = async t => { await t.button('Search or run').click(); await t.page.locator(dialog).waitFor(); await t.settle(250) }
const finds = (q, then) => async t => { await opens(t); await t.page.keyboard.type(q); await t.settle(150); await then?.(t) }
const press = async (t, key, n = 1) => { for (let i = 0; i < n; i++) await t.page.keyboard.press(key) }
const part = { crop: dialog, pad: 24 }
const restart = async t => { await finds('restart')(t); await t.page.getByRole('option', { name: 'Restart stopped agents' }).click(); await t.settle(150) }
const restarts = async t => { await restart(t); await t.button('Restart', { exact: true }).click(); await t.page.locator(toast).waitFor() }
const toEnd = async t => { await opens(t); await t.page.getByRole('listbox').evaluate(e => { e.scrollTop = e.scrollHeight }) }
const restarted = (isOk, message) => ({ 'POST /v1/agents/restart-stopped': ok({ isOk, message }) })
const noneStopped = w => { w.snapshot.agents = w.snapshot.agents.filter(a => !a.isStopped) }
const threeStopped = w => { noneStopped(w); addStopped(w) }

export default {
  id: 'search', name: 'Search and run', prefix: 'Search',
  hash: go({ screen: 'session', agentId: 'a-parser' }),
  world: w => { busy(w); addStopped(w, 1) },
  sections: [
    {
      id: 'open', title: 'Open', about: 'One box that finds anything in Dominus and runs common actions. Open it from the sidebar or with Ctrl+K.',
      code: ['screens/palette.tsx', 'ui.tsx'],
      boards: [
        { id: 'Open', title: 'Just opened', when: 'You opened it and have not typed. The first row is picked.', act: opens },
        { id: 'Open-End', title: 'Scrolled to the end', when: 'You scroll past the tickets to todos and actions.', ...part, act: toEnd },
        { id: 'Open-Small', title: 'In the smallest window', when: 'The box shrinks with the window and its list scrolls.', size: [960, 600], act: opens },
        { id: 'Open-Long', title: 'Long names', when: 'Rows that do not fit are cut short.', ...part, world: w => { const a = w.snapshot.agents; a[0].title = 'Retry failed checkouts with a backoff, a cap on the number of tries and a clear message for the customer'; a[1].cmd = 'Should I stream the file as it is read, or page it in blocks of a thousand rows and join the blocks at the end of the export?'; w.snapshot.agents = [a[0], a[1], ...a.filter(x => x.state === 'idle'), ...a.slice(2).filter(x => x.state !== 'idle')] }, act: opens },
        { id: 'Open-Loading', title: 'Still reading', when: 'PRs, tickets and todos have not arrived yet.', ...part, replies: { 'GET /v1/prs': PENDING, 'GET /v1/tickets': PENDING, 'GET /v1/todos': PENDING }, act: opens },
        { id: 'Open-Empty', title: 'Nothing but actions', when: 'No agent runs and there are no PRs, tickets or todos.', clip: dialog, world: w => { quiet(w); w.replies['GET /v1/prs'] = ok({ ...w.replies['GET /v1/prs'].body, counts: { mine: 0, reviewer: 0 }, prs: [] }); w.replies['GET /v1/tickets'] = ticketList([]); w.replies['GET /v1/todos'] = todoList([]) }, act: opens },
        { id: 'Open-Read-Failed', title: 'Tickets could not be read', when: 'One read failed. The rest still shows, and the banner behind says which part is missing.', replies: { 'GET /v1/tickets': fail(500, 'Something went wrong') }, act: opens },
      ],
    },
    {
      id: 'typing', title: 'Typing', about: 'Each letter narrows every group at once. The letters you typed are marked in yellow. Settings join in as soon as you type.',
      code: ['screens/palette.tsx', 'screens/ticket-search.ts'],
      boards: [
        { id: 'Type-Mixed', title: 'One word, several groups', when: 'You typed checkout, which is in agents, a PR, tickets and a todo.', act: finds('checkout') },
        { id: 'Type-Agent', title: 'By repo', when: 'You typed a repo name. It matches even where the name is not in the row.', ...part, act: finds('billing') },
        { id: 'Type-Pr', title: 'By PR number', when: 'You typed a PR number with its hash sign.', ...part, act: finds('#231') },
        { id: 'Type-Ticket', title: 'By ticket number', when: 'You typed only the number of a ticket.', ...part, act: finds('412') },
        { id: 'Type-Status', title: 'By ticket status', when: 'You typed the name of a column on your board.', ...part, act: finds('in review') },
        { id: 'Type-Unassigned', title: 'Tickets nobody has', when: 'You typed unassigned. The list holds your own tickets and the ones nobody has.', ...part, act: finds('unassigned') },
        { id: 'Type-Todo', title: 'A todo', when: 'You typed words from a todo.', ...part, act: finds('release notes') },
        { id: 'Type-Settings', title: 'Settings', when: 'You typed a word from a setting. At most six settings show.', ...part, act: finds('effort') },
        { id: 'Type-Action', title: 'An action', when: 'You typed the name of an action.', ...part, act: finds('log') },
        { id: 'Type-Nothing', title: 'Nothing matches', when: 'You can still start a new agent with what you typed.', act: finds('Add dark mode to the invoice PDF') },
      ],
    },
    {
      id: 'tickets', title: 'All tickets', about: 'Every group stops at six rows. Tickets can show the rest without leaving the box.',
      code: ['screens/palette.tsx'],
      boards: [
        { id: 'Tickets-More', title: 'Show all tickets', when: 'More than six tickets match and you moved down to Show all.', act: async t => { await finds('ENG')(t); await t.page.getByRole('option', { name: /^Show \d+ more/ }).hover() } },
        { id: 'Tickets-All', title: 'Every ticket', when: 'You picked Show all. The seventh ticket is picked and the box stays open.', act: async t => { await finds('ENG')(t); await t.page.getByRole('option', { name: /^Show \d+ more/ }).click() } },
        { id: 'Tickets-Six', title: 'Six tickets or fewer', when: 'Everything fits, so there is nothing more to show.', ...part, world: w => { w.replies['GET /v1/tickets'] = ticketList(tickets().slice(0, 6)) }, act: finds('ENG') },
      ],
    },
    {
      id: 'picking', title: 'Picking a row', about: 'The arrow keys and the pointer move the same highlight. Enter opens it, and Ctrl+Enter opens an agent in its own window.',
      code: ['screens/palette.tsx'],
      boards: [
        { id: 'Pick-Key', title: 'Picked with the arrow keys', when: 'You pressed the down arrow three times.', act: async t => { await opens(t); await press(t, 'ArrowDown', 3) } },
        { id: 'Pick-Key-Far', title: 'The list follows the keys', when: 'You kept pressing down until the list scrolled.', ...part, act: async t => { await opens(t); await press(t, 'ArrowDown', 18) } },
        { id: 'Pick-Pointer', title: 'Picked with the pointer', when: 'You point at a row.', ...part, hover: true, act: async t => { await opens(t); await t.page.getByRole('option', { name: /Review ENG-398/ }).hover() } },
      ],
    },
    {
      id: 'restart', title: 'Restart stopped agents', about: 'This action restarts every background agent that stopped, after one question. Type its name to see it.',
      code: ['screens/palette.tsx', '../../../backend/services/agents.ts'],
      boards: [
        { id: 'Restart', title: 'The action', when: 'You typed restart.', ...part, act: finds('restart') },
        { id: 'Restart-One', title: 'One agent is stopped', when: 'You picked the action.', act: restart },
        { id: 'Restart-Many', title: 'Several agents are stopped', when: 'You picked the action. The question says how many.', world: threeStopped, act: restart },
        { id: 'Restart-None', title: 'No agent is stopped', when: 'You picked the action and there is nothing to restart.', world: noneStopped, act: async t => { await restart(t); await t.page.locator(toast).waitFor() } },
        { id: 'Restart-Done', title: 'Restarted', when: 'Every stopped agent started again.', replies: restarted(true, 'Restarted 3 of 3 stopped agents'), world: threeStopped, act: restarts },
        { id: 'Restart-Some', title: 'Not all restarted', when: 'One of them could not be started again.', size: [1200, 900], crop: toast, pad: 16, replies: restarted(false, 'Restarted 2 of 3 stopped agents'), world: threeStopped, act: restarts },
        { id: 'Restart-Failed', title: 'dominusd stopped meanwhile', when: 'dominusd stopped before it could answer.', size: [1200, 900], crop: toast, pad: 16, replies: { 'POST /v1/agents/restart-stopped': { status: 0, type: '', body: { title: 'socket hang up' } } }, act: restarts },
      ],
    },
  ],
}

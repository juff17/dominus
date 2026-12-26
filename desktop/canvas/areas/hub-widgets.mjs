import { ok, fail, PENDING, go, min } from '../world.mjs'
import { readable } from './blob-data.mjs'
import { SERVICE, beside, busy, fill, layout, line, logLines, status, stream, ticketView, tickets } from './hub-data.mjs'

const w = (t, type) => t.page.locator(`[data-widget=${type}]`)
const of = (type, width, height, o = {}) => ({ clip: `[data-widget=${type}]`, replies: { 'GET /v1/hub': beside(type, width, height, o) } })
const menu = async (t, type) => { await w(t, type).hover(); await w(t, type).locator('.hw-dots').click() }
const BROKEN = fail(500, 'Something went wrong')
const TAIL = { option: SERVICE }
const PATHS = ['/v1/prs', '/v1/pipelines', '/v1/monitors', '/v1/tickets', '/v1/tickets/drafts', '/v1/todos', '/v1/watchers', '/v1/diagrams']
const READS = PATHS.map(p => `GET ${p}`)
const each = (keys, v) => Object.fromEntries(keys.map(k => [k, v]))

const EVERY = [
  ['board', 0, 0, 8, 10], ['sessions', 0, 10, 4, 11], ['approvals', 4, 10, 4, 11], ['notes', 0, 21, 4, 10], ['todo', 4, 21, 4, 10],
  ['ticket-board', 8, 0, 6, 11], ['terminal', 8, 11, 6, 10], ['log-tail', 8, 21, 6, 10, TAIL],
  ['prs', 14, 0, 4, 5], ['pipelines', 14, 5, 4, 5], ['monitors', 14, 10, 4, 5], ['tickets', 14, 15, 4, 5], ['drafts', 14, 20, 4, 5], ['log-watchers', 14, 25, 4, 6],
]
const none = x => {
  const s = x.snapshot
  s.agents = []
  s.proposals = []
  s.notes = []
  s.counts = { needs: 0, working: 0, done: 0, idle: 0, watching: 0, monitors: 0, proposals: 0, notes: 0 }
  for (const [path, key] of [['prs', 'prs'], ['pipelines', 'pipelines'], ['monitors', 'monitors'], ['tickets', 'tickets'], ['tickets/drafts', 'drafts'], ['todos', 'todos'], ['watchers', 'watchers'], ['diagrams', 'sessions']]) x.replies[`GET /v1/${path}`].body[key] = []
  x.replies['GET /v1/watchers'].body.reports = []
  x.replies['GET /v1/tickets/drafts'].body.unseen = 0
}
const dropDone = async t => {
  const fire = (el, type) => t.page.evaluate(([q, kind]) => document.querySelector(q).dispatchEvent(new DragEvent(kind, { bubbles: true, cancelable: true, dataTransfer: new DataTransfer() })), [el, type])
  for (const [el, type] of [['[data-ticket=ENG-415]', 'dragstart'], ['section[aria-label="Mine: Done"]', 'dragover'], ['section[aria-label="Mine: Done"]', 'drop']]) { await fire(el, type); await t.settle(60) }
  await t.page.locator('.toast').waitFor()
}
const toggled = ms => async t => { await t.settle(ms); await w(t, 'log-tail').getByRole('button', { name: 'Pause' }).waitFor() }

const KINDS = [
  ['board', 'Board', [8, 12], [8, 7], [18, 12], '', { small: 'The cards keep their size, and each lane scrolls.', wide: 'There is room for a lane of its own for idle sessions.' }],
  ['sessions', 'Sessions', [5, 12], [4, 4], [9, 12], '', { small: 'Only the name and the time are left.', wide: 'It says what each session is doing.', empty: 'No session is open.' }],
  ['terminal', 'Terminal', [8, 14], [6, 8], [18, 14], '/v1/agents/*/transcript', { small: 'Only the last lines fit.', wide: 'Long lines fit without wrapping.', empty: 'It follows the session waiting longest, and none waits.' }],
  ['approvals', 'Approvals', [5, 8], [4, 4], [9, 8], '', { small: 'The list scrolls.', wide: 'It adds the repo and what is in the push.', empty: 'No agent wants to send anything out.' }],
  ['notes', 'Notes', [5, 5], [4, 4], [8, 6], '', { small: 'The list scrolls.', wide: 'It adds the message beside its title.', empty: 'No agent left you a note.' }],
  ['prs', 'Prs', [5, 9], [4, 4], [10, 14], '/v1/prs', { small: 'Only the number, title and checks are left.', wide: 'It adds the repo, the reviews and how far behind the branch is.', empty: 'You have no pull requests open or to review.' }],
  ['pipelines', 'Pipelines', [5, 8], [4, 4], [9, 8], '/v1/pipelines', { small: 'Only the wheel and its button are left.', wide: 'It adds the run and says what waits or failed.', empty: 'No pipeline has run lately.' }],
  ['monitors', 'Monitors', [5, 7], [4, 4], [9, 7], '/v1/monitors', { small: 'The time is left out.', wide: 'It adds what each one saw last.', empty: 'No monitor is running.' }],
  ['tickets', 'Tickets', [5, 10], [4, 4], [10, 11], '/v1/tickets', { small: 'The list scrolls.', wide: 'It adds the column, and the state of the agent in words.', empty: 'The board holds no tickets for you.' }],
  ['ticket-board', 'TicketBoard', [8, 12], [6, 6], [18, 18], '/v1/tickets', { small: 'The columns keep their width, so the board scrolls sideways.', wide: 'Every card shows its type.', empty: 'The sprint holds no tickets.' }],
  ['drafts', 'Drafts', [5, 5], [4, 4], [8, 6], '/v1/tickets/drafts', { small: 'The time is left out.', wide: 'It adds the repo.', empty: 'No agent has written a ticket draft.' }],
  ['todo', 'Todo', [5, 7], [4, 4], [8, 7], '/v1/todos', { small: 'The repo is left out.', wide: 'It adds the repo.', empty: 'You have nothing left to do.' }],
  ['log-watchers', 'LogWatchers', [5, 7], [4, 4], [10, 11], '/v1/watchers', { small: 'Start an agent is left out.', wide: 'It adds the service and the Start an agent button.', empty: 'No log watcher is running.' }],
  ['log-tail', 'LogTail', [8, 14], [6, 6], [18, 14], '', { small: 'The pod names are left out.', wide: 'Long lines fit.' }],
  ['diagrams', 'Diagrams', [5, 9], [4, 6], [12, 16], '/v1/diagrams', { small: 'The drawing shrinks to fit.', wide: 'The drawing is shown at its own size at most.', empty: 'No agent has drawn anything.' }],
]
const drawn = async t => { await readable(t); await t.page.locator('[data-testid=diagram-image]').waitFor() }
const later = path => async t => {
  t.reply(`GET ${path}`, BROKEN)
  await t.page.clock.setFixedTime(Date.parse('2026-12-19T15:10:00-05:00'))
  if (path.includes('*')) t.w.snapshot.agents.find(a => a.id === 'a-export').last = { who: 'agent', text: 'Still waiting for your answer.' }
  else t.w.snapshot.revs = { [path]: '2' }
  await t.snapshot()
  await w(t, t.type).getByText(/^from 6m ago$/).waitFor()
}
function shared([type, name, def, small, wide, path, say]) {
  const o = type === 'log-tail' ? TAIL : {}
  const draws = type === 'diagrams' ? { act: drawn } : {}
  return [
    { id: `${name}-Small`, title: 'At its smallest', when: say.small, ...of(type, ...small, o), ...draws },
    { id: `${name}-Wide`, title: 'At its widest', when: say.wide, ...of(type, ...wide, o), world: type === 'prs' ? busy : undefined, ...draws },
    ...(type === 'log-tail' ? [{ id: `${name}-Empty`, title: 'No service picked', when: 'You have just added the widget.', ...of(type, ...def) }] : type === 'board' ? [{ id: `${name}-Empty`, title: 'No sessions', when: 'No session is open.', ...of(type, ...def), world: none }] : [{ id: `${name}-Empty`, title: 'Empty', when: say.empty, ...of(type, ...def), world: none }]),
    { id: `${name}-Loading`, title: 'Loading', when: 'It hasn’t been read yet.', ...of(type, ...def, o), world: x => { if (type === 'log-tail') x.logs = []; else if (path) x.replies[`GET ${path}`] = PENDING; else x.replies['GET /v1/snapshot'] = PENDING } },
    ...(path ? [
      { id: `${name}-Read-Failed`, title: 'Couldn’t be read', when: 'The read failed. It tries again after 30 seconds.', ...of(type, ...def), world: x => { x.replies[`GET ${path}`] = BROKEN } },
      { id: `${name}-Stale`, title: 'Old data', when: 'A later read failed, so it keeps what it had and says how old that is.', ...of(type, ...def), act: async t => { if (type === 'diagrams') await drawn(t); t.type = type; await later(path)(t) } },
    ] : []),
  ]
}
const withShared = def => ({ ...def, sections: def.sections.map(s => { const k = KINDS.find(x => x[0] === s.id); return k ? { ...s, boards: [...s.boards, ...shared(k)] } : s }) })

export default withShared({
  id: 'hub-widgets', name: 'Hub: widgets', prefix: 'HubW', hash: go({ screen: 'hub' }), world: fill,
  sections: [
    {
      id: 'groups', title: 'All widgets', about: 'The widgets together, and the states they share. You choose which ones the Hub shows.',
      code: ['screens/hub/widgets.tsx', 'screens/hub/frame.tsx', '../../../backend/services/hub/layout.ts'],
      boards: [
        { id: 'Group-Agents', title: 'Agents: Board, Sessions, Terminal', when: 'The Hub holds the three widgets about your agents.', replies: { 'GET /v1/hub': layout(['board', 0, 0, 10, 14], ['sessions', 0, 14, 10, 18], ['terminal', 10, 0, 8, 30]) }, world: busy },
        { id: 'Group-Plan', title: 'Waiting for you, and planning', when: 'The Hub holds Approvals, Notes, Ticket board, Tickets, Drafts and Todo.', replies: { 'GET /v1/hub': layout(['approvals', 0, 0, 5, 8], ['notes', 0, 8, 5, 6], ['drafts', 0, 14, 5, 6], ['todo', 0, 20, 5, 12], ['ticket-board', 5, 0, 13, 22], ['tickets', 5, 22, 10, 10]) } },
        { id: 'Group-Code', title: 'Code: PRs, Pipelines, Monitors', when: 'The Hub holds the three widgets about your code.', replies: { 'GET /v1/hub': layout(['prs', 0, 0, 9, 24], ['pipelines', 9, 0, 9, 12], ['monitors', 9, 12, 9, 12]) }, world: busy },
        { id: 'Group-Logs', title: 'Logs and diagrams', when: 'The Hub holds Log tail, Log watchers and Diagrams.', replies: { 'GET /v1/hub': layout(['log-tail', 0, 0, 11, 30, TAIL], ['log-watchers', 11, 0, 7, 14], ['diagrams', 11, 14, 7, 16]) }, act: async t => { await readable(t); await t.page.locator('[data-testid=diagram-image]').waitFor() } },
        { id: 'Smallest', title: 'Small widgets', when: 'You made the widgets about as small as they go, so the lists keep only their main columns.', replies: { 'GET /v1/hub': layout(['board', 0, 0, 8, 7], ['terminal', 8, 0, 6, 8], ['approvals', 14, 0, 4, 4], ['notes', 14, 4, 4, 4], ['ticket-board', 0, 7, 8, 6], ['log-tail', 8, 8, 6, 6, TAIL], ['prs', 14, 8, 4, 4], ['pipelines', 14, 12, 4, 4], ['monitors', 14, 16, 4, 4], ['tickets', 0, 13, 4, 4], ['drafts', 4, 13, 4, 4], ['sessions', 0, 17, 4, 4], ['todo', 4, 17, 4, 4], ['log-watchers', 8, 14, 6, 7]) } },
        { id: 'Widest', title: 'Wide widgets show more columns', when: 'You made the widgets as wide as they go.', replies: { 'GET /v1/hub': layout(['board', 0, 0, 18, 8], ['approvals', 0, 8, 9, 5], ['sessions', 9, 8, 9, 5], ['prs', 0, 13, 9, 5], ['pipelines', 9, 13, 9, 5], ['monitors', 0, 18, 9, 5], ['tickets', 9, 18, 9, 5], ['notes', 0, 23, 8, 4], ['drafts', 0, 27, 8, 4], ['log-watchers', 8, 23, 10, 8]) } },
        { id: 'Loading', title: 'Every widget loading', when: 'Dominus has just started and nothing has been read yet.', replies: { 'GET /v1/hub': layout(...EVERY), 'GET /v1/snapshot': PENDING, ...each(READS, PENDING) }, world: x => { x.logs = [] } },
        { id: 'Empty', title: 'Every widget empty', when: 'You have no agents, pull requests, tickets or log watchers yet, and no service is picked.', replies: { 'GET /v1/hub': layout(...EVERY.map(([type, ...at]) => [type === 'notes' ? 'diagrams' : type, ...at.slice(0, 4)])) }, world: none },
        { id: 'Failed', title: 'Every read failed', when: 'Each widget that reads for itself got an error. It tries again after 30 seconds.', replies: { 'GET /v1/hub': layout(...EVERY), ...each(READS, BROKEN), 'GET /v1/agents/*/transcript': BROKEN }, world: x => { x.logs = [{ type: 'connection', data: { isUp: false, status: 429, err: 'Too many logs are open at once. Close one first' } }] } },
        { id: 'Stale', title: 'Old data, after a read failed', when: 'A later read failed, so each widget keeps what it had and says how old it is.', replies: { 'GET /v1/hub': layout(...EVERY) }, act: async t => { for (const k of READS) t.reply(k, BROKEN); await t.page.clock.setFixedTime(Date.parse('2026-12-19T15:10:00-05:00')); t.w.snapshot.revs = Object.fromEntries(PATHS.map(p => [p, '2'])); await t.snapshot(); await t.settle(400) } },
        { id: 'Not-Ready', title: 'Widgets that aren’t ready yet', when: 'A saved layout holds Console, Outside or Automations. The Add widget list doesn’t offer them.', replies: { 'GET /v1/hub': layout(['console', 0, 0, 8, 16], ['outside', 8, 0, 10, 16], ['automations', 0, 16, 9, 16], ['sessions', 9, 16, 9, 16]) } },
      { id: 'Not-Ready-Console', title: 'Console', when: 'It waits for a hub session that is always there.', ...of('console', 8, 10) },
      { id: 'Not-Ready-Outside', title: 'Outside', when: 'It waits for a kept list of outside changes.', ...of('outside', 8, 11) },
      { id: 'Not-Ready-Automations', title: 'Automations', when: 'It waits for a record of what rules did.', ...of('automations', 5, 7) },
      ],
    },
    { id: 'board', title: 'Board', about: 'Your sessions as cards in lanes. Done and idle share a lane until there is room for four.', code: ['screens/hub/widgets.tsx'], boards: [
      { id: 'Board', title: 'Three lanes', when: 'The widget is at its usual size.', ...of('board', 8, 12) },
      { id: 'Board-No-Idle', title: 'Wide, with no idle lane', when: 'You chose Never for the idle lane, so idle sessions stay under Done.', ...of('board', 14, 12, { option: 'off' }) },
    ] },
    { id: 'sessions', title: 'Sessions', about: 'Every session in one list, the ones that need you first.', code: ['screens/hub/widgets.tsx'], boards: [
      { id: 'Sessions', title: 'Every session', when: 'The widget is at its usual size.', ...of('sessions', 5, 12) },
      { id: 'Sessions-Live', title: 'Needs you and working', when: 'You chose Needs you and working in the ⋯ menu.', ...of('sessions', 5, 12, { option: 'live' }) },
      { id: 'Sessions-Needs', title: 'Only the ones that need you', when: 'You chose Needs you in the ⋯ menu.', ...of('sessions', 5, 12, { option: 'needs' }) },
    ] },
    { id: 'terminal', title: 'Terminal', about: 'What one session says, as it says it. It follows the session that has waited longest, or one you pick.', code: ['screens/hub/widgets.tsx'], boards: [
      { id: 'Terminal', title: 'The session waiting longest', when: 'A session needs you, so the widget offers Answer and Open session.', ...of('terminal', 8, 14) },
      { id: 'Terminal-Working', title: 'A session you picked', when: 'The picked session is working and needs nothing.', ...of('terminal', 8, 14, { option: 'a-parser' }) },
      { id: 'Terminal-Menu', title: 'Picking a session', when: 'You clicked ⋯. It lists the sessions that aren’t idle.', hover: true, ...of('terminal', 8, 14), act: t => menu(t, 'terminal') },
      { id: 'Terminal-Closed', title: 'The picked session has ended', when: 'The session you picked has ended.', ...of('terminal', 8, 14, { option: 'a-old' }) },
    ] },
    { id: 'approvals', title: 'Approvals', about: 'What agents want to send out under your name.', code: ['screens/hub/widgets.tsx'], boards: [
      { id: 'Approvals', title: 'Five to approve, one failed', when: 'Agents proposed work, and one approved comment failed.', ...of('approvals', 5, 8) },
    ] },
    { id: 'notes', title: 'Notes', about: 'What agents told you.', code: ['screens/hub/widgets.tsx'], boards: [
      { id: 'Notes', title: 'Three notes', when: 'The widget is at its usual size.', ...of('notes', 5, 5) },
    ] },
    { id: 'prs', title: 'PRs', about: 'Your pull requests and the ones you review, with their checks.', code: ['screens/hub/widgets.tsx', 'screens/wheel.tsx'], boards: [
      { id: 'Prs', title: 'All pull requests', when: 'The widget is at its usual size.', ...of('prs', 5, 9) },
      { id: 'Prs-Mine', title: 'Only yours', when: 'You chose Mine in the ⋯ menu.', ...of('prs', 5, 9, { option: 'mine' }) },
      { id: 'Prs-Review', title: 'Only the ones to review', when: 'You chose To review in the ⋯ menu.', ...of('prs', 5, 9, { option: 'review' }) },
    ] },
    { id: 'pipelines', title: 'Pipelines', about: 'Each pipeline as a wheel, with Run or Retry on its row.', code: ['screens/hub/widgets.tsx', 'screens/pipe-status.tsx'], boards: [
      { id: 'Pipelines', title: 'Waiting, failed and running', when: 'One waits for you, one failed, one runs and one tries again when it ends.', ...of('pipelines', 5, 8) },
      { id: 'Pipelines-Hot', title: 'Only waiting or failed', when: 'You chose Waiting or failed in the ⋯ menu.', ...of('pipelines', 5, 8, { option: 'hot' }) },
      { id: 'Pipelines-Ask', title: 'Run on production?', when: 'You clicked Run on a job that goes to production.', ...of('pipelines', 5, 8), act: t => w(t, 'pipelines').getByRole('button', { name: 'Run', exact: true }).click() },
      { id: 'Pipelines-Busy', title: 'Waiting for the retry', when: 'You clicked Retry and the host hasn’t answered yet.', ...of('pipelines', 5, 8), world: x => { x.replies['POST /v1/pipelines/*/jobs/*/retry'] = PENDING }, act: t => w(t, 'pipelines').getByRole('button', { name: 'Retry', exact: true }).click() },
      { id: 'Pipelines-Retried', title: 'A job was retried: toast', when: 'You clicked Retry on a failed pipeline.', replies: { 'GET /v1/hub': beside('pipelines', 5, 8), 'POST /v1/pipelines/*/jobs/*/retry': ok({ isOk: true, message: 'Retried lint' }) }, act: async t => { await w(t, 'pipelines').getByRole('button', { name: 'Retry', exact: true }).click(); await t.page.locator('.toast').waitFor() } },
      { id: 'Pipelines-Refused', title: 'The job didn’t run: toast', when: 'The host turned the job down.', replies: { 'GET /v1/hub': beside('pipelines', 5, 8), 'POST /v1/pipelines/*/gates/*/run': ok({ isOk: false, message: "Couldn’t run deploy-production: HTTP 403 from gitlab.acme.dev" }) }, act: async t => { await w(t, 'pipelines').getByRole('button', { name: 'Run', exact: true }).click(); await w(t, 'pipelines').getByRole('button', { name: 'Run it' }).click(); await t.page.locator('.toast').waitFor() } },
      { id: 'Pipelines-Ran', title: 'The job runs: toast', when: 'You ran the production job.', clip: '.toast', replies: { 'GET /v1/hub': beside('pipelines', 5, 8), 'POST /v1/pipelines/*/gates/*/run': ok({ isOk: true, message: 'Ran deploy-production on v2.14.0' }) }, act: async t => { for (const name of ['Run', 'Run it']) await w(t, 'pipelines').getByRole('button', { name, exact: true }).click(); await t.page.locator('.toast').waitFor() } },
      { id: 'Pipelines-Changed', title: 'The job had changed: toast', when: 'Somebody else ran the job while you looked at it.', clip: '.toast', replies: { 'GET /v1/hub': beside('pipelines', 5, 8), 'POST /v1/pipelines/*/gates/*/run': ok({ isOk: false, message: "deploy-production changed since it was shown (it is running), so it didn’t run; r refreshes" }) }, act: async t => { for (const name of ['Run', 'Run it']) await w(t, 'pipelines').getByRole('button', { name, exact: true }).click(); await t.page.locator('.toast').waitFor() } },
      { id: 'Pipelines-Later', title: 'It tries again later: toast', when: 'GitHub retries a job only when its whole run has ended.', clip: '.toast', replies: { 'GET /v1/hub': beside('pipelines', 5, 8), 'POST /v1/pipelines/*/jobs/*/retry': ok({ isOk: true, message: 'lint will be retried when the run ends' }) }, act: async t => { for (const name of ['Retry']) await w(t, 'pipelines').getByRole('button', { name, exact: true }).click(); await t.page.locator('.toast').waitFor() } },
      { id: 'Pipelines-Not-Retried', title: 'The retry failed: toast', when: 'The host turned the retry down.', clip: '.toast', replies: { 'GET /v1/hub': beside('pipelines', 5, 8), 'POST /v1/pipelines/*/jobs/*/retry': ok({ isOk: false, message: "Couldn’t retry lint: HTTP 403 from github.com" }) }, act: async t => { for (const name of ['Retry']) await w(t, 'pipelines').getByRole('button', { name, exact: true }).click(); await t.page.locator('.toast').waitFor() } },
      { id: 'Pipelines-Undone', title: 'The retry was called off: toast', when: 'You clicked Undo on a pipeline that would try again.', clip: '.toast', replies: { 'GET /v1/hub': beside('pipelines', 5, 8), 'POST /v1/proposals/*/reject': ok({ isOk: true, message: 'Canceled before it ran' }) }, act: async t => { for (const name of ['Undo']) await w(t, 'pipelines').getByRole('button', { name, exact: true }).click(); await t.page.locator('.toast').waitFor() } },
    ] },
    { id: 'monitors', title: 'Monitors', about: 'What each monitor saw last.', code: ['screens/hub/widgets.tsx', 'screens/running-model.ts'], boards: [
      { id: 'Monitors', title: 'A pull request needs you', when: 'The widget is at its usual size.', ...of('monitors', 5, 7) },
      { id: 'Monitors-Needs', title: 'Only the ones that need you', when: 'You chose Needs you in the ⋯ menu.', ...of('monitors', 5, 7, { option: 'needs' }) },
      { id: 'Monitors-Other', title: 'A monitor of another kind', when: 'An agent watches something that isn’t a pull request, a pipeline or a log.', ...of('monitors', 5, 8), world: x => { const m = x.replies['GET /v1/monitors'].body.monitors; m.push({ ...m[3], key: 'a-infra:b1', agentId: 'a-infra', kind: 'other', state: 'watching', title: 'Terraform drift', target: 'terraform plan finishes', lastEvent: null, startedAt: min(13) }) } },
    ] },
    { id: 'tickets', title: 'Tickets', about: 'Your tickets in a list, with who works on each.', code: ['screens/hub/widgets.tsx', 'screens/hub/ticketboard.tsx'], boards: [
      { id: 'Tickets', title: 'All tickets', when: 'The widget is at its usual size.', ...of('tickets', 5, 10) },
      { id: 'Tickets-Mine', title: 'Only yours', when: 'You chose Mine in the ⋯ menu.', ...of('tickets', 5, 10, { option: 'mine' }) },
      { id: 'Tickets-Free', title: 'Only the ones nobody works on', when: 'You chose Nobody on it in the ⋯ menu.', ...of('tickets', 5, 10, { option: 'free' }) },
      { id: 'Tickets-Agents', title: 'What each agent is doing', when: 'Agents on your tickets need you, work, are done, wait idle or have ended.', ...of('tickets', 8, 10), world: x => { const list = tickets().slice(3, 8).map((i, n) => ({ ...i, agents: { work: ['a-checkout', 'a-parser', 'a-login', 'a-infra', 'a-old'][n], review: null, test: null } })); x.replies['GET /v1/tickets'] = ok(ticketView({ tickets: list })) } },
      { id: 'Tickets-Setup', title: 'Jira isn’t connected', when: 'Dominus has no Jira login yet.', ...of('tickets', 5, 10), world: x => { x.replies['GET /v1/tickets'] = ok(ticketView({ board: null, tickets: [], missing: ['site', 'email', 'token'], fetchedAt: 0 })) } },
    ] },
    { id: 'ticket-board', title: 'Ticket board', about: 'Your Jira board in columns. Drag a ticket to move it in Jira.', code: ['screens/hub/ticketboard.tsx', 'screens/ticket-moves.ts'], boards: [
      { id: 'TicketBoard', title: 'Unassigned and mine', when: 'The widget is at its usual size.', ...of('ticket-board', 8, 12) },
      { id: 'TicketBoard-Mine', title: 'Only my tickets', when: 'You chose Mine in the ⋯ menu.', ...of('ticket-board', 10, 18, { option: 'mine' }) },
      { id: 'TicketBoard-Unassigned', title: 'Only the ones without an owner', when: 'You chose Unassigned in the ⋯ menu.', ...of('ticket-board', 10, 18, { option: 'unassigned' }) },
      { id: 'TicketBoard-Done', title: 'Done tickets shown', when: 'Show done is on in Settings, so the last column holds cards.', ...of('ticket-board', 10, 18, { option: 'mine' }), world: x => { x.replies['GET /v1/tickets'] = ok(ticketView({ showDone: true })) } },
      { id: 'TicketBoard-Drag', title: 'Dragging a ticket', when: 'You hold a ticket over another column of the same row.', ...of('ticket-board', 10, 18), act: async t => { await t.page.evaluate(() => { const at = (el, type, data) => el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: data })); window.__drag = new DataTransfer(); at(document.querySelector('[data-widget=ticket-board] [data-ticket=ENG-415]'), 'dragstart', window.__drag) }); await t.settle(60); await t.page.evaluate(() => document.querySelector('[data-widget=ticket-board] section[aria-label="Mine: In progress"]').dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: window.__drag }))) } },
      { id: 'TicketBoard-Moving', title: 'Moving in Jira', when: 'You dropped a ticket and Jira hasn’t answered yet.', ...of('ticket-board', 10, 18), world: x => { x.replies['GET /v1/tickets'] = ok(ticketView({ tickets: tickets().map(i => (i.key === 'ENG-415' ? { ...i, column: '20', isMoving: true } : i)) })) } },
      { id: 'TicketBoard-Old', title: 'Jira didn’t answer', when: 'The last read failed, so the board shows what it had.', ...of('ticket-board', 10, 18), world: x => { x.replies['GET /v1/tickets'] = ok(ticketView({ fetch: { state: 'failed', why: 'failed', err: "Jira didn’t answer on /rest/agile/1.0/board/42/sprint: timed out" } })) } },
      { id: 'TicketBoard-Failed', title: 'The board couldn’t be read', when: 'Jira turned down the first read of the board.', ...of('ticket-board', 10, 18), world: x => { x.replies['GET /v1/tickets'] = ok(ticketView({ board: null, tickets: [], fetchedAt: 0, fetch: { state: 'failed', why: 'auth', err: 'HTTP 401 on /rest/api/3/myself' } })) } },
      { id: 'TicketBoard-Setup', title: 'Jira isn’t connected', when: 'Dominus has no Jira login yet.', ...of('ticket-board', 8, 12), world: x => { x.replies['GET /v1/tickets'] = ok(ticketView({ board: null, tickets: [], missing: ['site', 'email', 'token'], fetchedAt: 0 })) } },
      { id: 'TicketBoard-First', title: 'Reading the board for the first time', when: 'Jira is connected and its first answer isn’t in yet.', ...of('ticket-board', 8, 12), world: x => { x.replies['GET /v1/tickets'] = ok(ticketView({ board: null, tickets: [], fetchedAt: 0, fetch: { state: 'loading' } })) } },
      { id: 'TicketBoard-Refused', title: 'Jira refused the move: toast', when: 'Jira’s workflow has no way to that column.', replies: { 'GET /v1/hub': beside('ticket-board', 10, 18), 'POST /v1/tickets/*/move': ok({ isOk: false, message: "ENG-415 can’t go to Done: Jira’s workflow has no way there from its status" }) }, act: dropDone },
      { id: 'TicketBoard-Moved', title: 'The ticket moved: toast', when: 'Jira took the move.', clip: '.toast', replies: { 'GET /v1/hub': beside('ticket-board', 10, 18), 'POST /v1/tickets/*/move': ok({ isOk: true, message: 'Moved ENG-415 to Done' }) }, act: dropDone },
      { id: 'TicketBoard-Fields', title: 'Jira asks for more: toast', when: 'Jira wants a field filled in before the ticket can go to that column.', clip: '.toast', replies: { 'GET /v1/hub': beside('ticket-board', 10, 18), 'POST /v1/tickets/*/move': ok({ isOk: false, message: "ENG-415 can’t go to Done from here: Jira asks for Resolution. Move it in Jira" }) }, act: dropDone },
    ] },
    { id: 'drafts', title: 'Drafts', about: 'Ticket drafts that agents write for you.', code: ['screens/hub/widgets.tsx'], boards: [
      { id: 'Drafts', title: 'Ready, writing, notes and refused', when: 'One draft waits for you, and the others are at other steps.', ...of('drafts', 5, 6) },
      { id: 'Drafts-Busy', title: 'Revising and submitting', when: 'An agent is working on your notes, and another draft is on its way to Jira.', ...of('drafts', 5, 5), world: x => { const d = x.replies['GET /v1/tickets/drafts'].body; d.drafts = [{ ...d.drafts[0], state: 'revising' }, { ...d.drafts[3], state: 'filing', refused: null }] } },
    ] },
    { id: 'todo', title: 'Todo', about: 'Your list, across repos. Tick the box when a thing is done.', code: ['screens/hub/widgets.tsx'], boards: [
      { id: 'Todo', title: 'Things to do', when: 'You have five things on your list.', ...of('todo', 5, 7) },
      { id: 'Todo-Failed', title: 'Not ticked off: toast', when: 'The todo was deleted somewhere else before you ticked it.', replies: { 'GET /v1/hub': beside('todo', 5, 7), 'PATCH /v1/todos/*': fail(404, 'That todo is gone.') }, act: async t => { await w(t, 'todo').locator('.check input').first().click(); await t.page.locator('.toast').waitFor() } },
    ] },
    { id: 'log-watchers', title: 'Log watchers', about: 'What each log watcher found last. One that needs you can hand its find to an agent.', code: ['screens/hub/logwatchers.tsx', 'screens/logs/reports.ts'], boards: [
      { id: 'LogWatchers', title: 'One found something', when: 'One found a problem, one can’t read its logs, and the rest are fine.', ...of('log-watchers', 5, 11) },
      { id: 'LogWatchers-Says', title: 'What a watcher can say', when: 'One waits for you in its session, one waits for trust, one starts, one has nothing to read and one isn’t watching yet.', ...of('log-watchers', 5, 11), world: x => { const all = [['Upload errors', 'needs', 'Its session is waiting for you'], ['Billing jobs', 'needs', 'Waiting for you to trust its folder, on the Board'], ['Mail queue', 'busy', 'Starting'], ['Cart errors', 'busy', 'Nothing to read yet'], ['Login spikes', 'busy', 'Not watching yet']]; const b = x.replies['GET /v1/watchers'].body; b.reports = []; b.watchers = all.map(([name, mood, say], i) => ({ ...b.watchers[4], id: `s${i}`, jobId: `job-s${i}`, name, mood, say, reads: [], startedAt: min(3 + i) })) } },
      { id: 'LogWatchers-Ended', title: 'Ended, with something for you', when: 'One watcher has stopped and another was cleared away, but what they found is still open.', ...of('log-watchers', 5, 7), world: x => { const b = x.replies['GET /v1/watchers'].body; b.watchers = [{ ...b.watchers[0], state: 'stopped', mood: 'off', say: 'Stopped', endedAt: min(2) }] } },
    ] },
    { id: 'log-tail', title: 'Log tail', about: 'One service, line by line, with its errors and warnings counted.', code: ['screens/hub/logtail.tsx', 'screens/logs/stream.ts', 'screens/logs/tally.ts'], boards: [
      { id: 'LogTail', title: 'Following a service', when: 'New lines show as they come, and the count covers the last minute.', ...of('log-tail', 8, 14, TAIL) },
      { id: 'LogTail-Spans', title: 'The time menu', when: 'You clicked the time the count covers.', replies: { 'GET /v1/hub': beside('log-tail', 8, 14, TAIL) }, act: t => w(t, 'log-tail').locator('select').click() },
      { id: 'LogTail-Menu', title: 'The ⋯ menu', when: 'You clicked ⋯. Change service opens the picker again.', hover: true, ...of('log-tail', 8, 14, TAIL), act: t => menu(t, 'log-tail') },
      { id: 'LogTail-Counting', title: 'Counting…', when: 'You chose 4 hours and the older lines are being read.', ...of('log-tail', 8, 14, { ...TAIL, span: '4h' }), world: x => { x.replies['GET /v1/logs/search'] = PENDING } },
      { id: 'LogTail-No-Count', title: 'Couldn’t count', when: 'The older lines couldn’t be read.', ...of('log-tail', 8, 14, { ...TAIL, span: '4h' }), world: x => { x.replies['GET /v1/logs/search'] = fail(409, 'None of its pods has started yet') } },
      { id: 'LogTail-Part', title: 'Only part was counted', when: 'There were more lines than Dominus counts, so the numbers end in a plus.', ...of('log-tail', 8, 14, { ...TAIL, span: '1d' }), world: x => { x.replies['GET /v1/logs/search'] = ok({ lines: Array.from({ length: 1240 }, (_, i) => line(200 + i * 60, i % 5 ? 'warn' : 'error', `level=warn msg="card provider slow" n=${i}`)), total: 8210, isCut: false, why: null, reach: null }) } },
      { id: 'LogTail-Paused', title: 'Paused', when: 'You clicked Pause.', ...of('log-tail', 8, 14, TAIL), act: async t => { await toggled(300)(t); await w(t, 'log-tail').getByRole('button', { name: 'Pause' }).click() } },
      { id: 'LogTail-Scrolled', title: 'Scrolled up', when: 'You scrolled up, so it stops following until you press Resume.', ...of('log-tail', 8, 14, TAIL), act: async t => { await toggled(300)(t); await t.page.locator('.vlist').evaluate(el => { el.scrollTop = 0 }); await w(t, 'log-tail').getByRole('button', { name: 'Resume' }).waitFor() } },
      { id: 'LogTail-Lost', title: 'The connection is lost', when: 'Dominus stopped answering while lines were showing.', ...of('log-tail', 8, 14, TAIL), world: x => { x.logs = [...stream(), { type: 'connection', data: { isUp: false } }] } },
      { id: 'LogTail-Not-Ready', title: 'Some pods aren’t ready', when: 'One of the three pods isn’t ready to take work.', ...of('log-tail', 8, 14, TAIL), world: x => { x.logs = stream({ status: status({ say: '1 of 3 not ready', tone: 'warn', ready: 2, notReady: [{ pod: 'checkout-api-7b9d4c5f6-tq7zz', short: 'tq7zz', say: 'CrashLoopBackOff, 3 restarts' }] }) }) } },
      { id: 'LogTail-Down', title: 'No pod is ready', when: 'Every pod of the service keeps crashing.', ...of('log-tail', 8, 14, TAIL), world: x => { x.logs = stream({ status: status({ say: '3 of 3 not ready', tone: 'bad', ready: 0 }) }) } },
      { id: 'LogTail-Rollout', title: 'A new version rolls out', when: 'One of the three pods has the new version.', ...of('log-tail', 8, 14, TAIL), world: x => { x.logs = stream({ status: status({ say: 'Rolling out, 1 of 3', rollout: { state: 'running', version: '2.14.0', updated: 1, ready: 3, want: 3, startedAt: min(2), progressAt: min(1) } }) }) } },
      { id: 'LogTail-Stalled', title: 'A rollout is stuck', when: 'The new version hasn’t come further for ten minutes.', ...of('log-tail', 8, 14, TAIL), world: x => { x.logs = stream({ status: status({ say: 'Rollout stalled 10m', tone: 'warn', ready: 2, rollout: { state: 'stalled', version: '2.14.0', updated: 1, ready: 2, want: 3, startedAt: min(13), progressAt: min(10) } }) }) } },
      { id: 'LogTail-Off', title: 'Scaled to zero', when: 'Nobody runs the service right now, and the lines are from before.', ...of('log-tail', 8, 14, TAIL), world: x => { x.logs = stream({ status: status({ say: 'scaled to 0', tone: 'off', total: 0, ready: 0 }) }) } },
      { id: 'LogTail-No-Lines', title: 'No lines yet', when: 'The service has said nothing since it was opened.', ...of('log-tail', 8, 14, TAIL), world: x => { x.logs = stream({ lines: [] }) } },
      { id: 'LogTail-Unreachable', title: 'The cluster can’t be reached', when: 'The cluster didn’t answer, and no lines were read before.', ...of('log-tail', 8, 14, TAIL), world: x => { x.logs = stream({ lines: [], status: null, problem: 'Unable to connect to the server: dial tcp 10.4.0.12:443: i/o timeout' }) } },
      { id: 'LogTail-Refused', title: 'Too many logs open', when: 'Dominus turned the place down. It doesn’t try again by itself.', ...of('log-tail', 8, 14, TAIL), world: x => { x.logs = [{ type: 'connection', data: { isUp: false, status: 429, err: 'Too many logs are open at once. Close one first' } }] } },
      { id: 'LogTail-Local', title: 'A service in Docker', when: 'The service runs on this machine, so the strip says how long it has been up.', ...of('log-tail', 8, 14, { option: 'local/shop/api' }), world: x => { x.logs = stream({ status: status({ place: 'local/shop/api', kind: 'container', say: 'Up 3 hours', total: 1, ready: 1 }), lines: logLines().filter(l => l.kind === 'line').map(l => ({ ...l, place: 'local/shop/api/shop-api-1', pod: 'shop-api-1', short: 'api-1' })) }) } },
      { id: 'LogTail-Pick', title: 'Picking a service: where', when: 'You clicked Pick a service.', ...of('log-tail', 8, 14), act: t => w(t, 'log-tail').getByRole('button', { name: 'Pick a service' }).click() },
      { id: 'LogTail-Pick-Looking', title: 'Picking a service: looking', when: 'The cluster hasn’t said what it holds yet.', ...of('log-tail', 8, 14), world: x => { const was = x.replies['GET /v1/logs/places']; x.replies['GET /v1/logs/places'] = q => (q.query.get('path') ? PENDING : was(q)) }, act: async t => { await w(t, 'log-tail').getByRole('button', { name: 'Pick a service' }).click(); await w(t, 'log-tail').getByRole('button', { name: /^prod-eu/ }).click() } },
      { id: 'LogTail-Pick-Typed', title: 'Picking a service: a whole path', when: 'You typed a path, and the list offers to open it.', ...of('log-tail', 8, 14), act: async t => { await w(t, 'log-tail').getByRole('button', { name: 'Pick a service' }).click(); await w(t, 'log-tail').locator('.log-find input').fill('prod-eu/shop/cart') } },
      { id: 'LogTail-Pick-Service', title: 'Picking a service: the last step', when: 'You chose a cluster and a namespace.', ...of('log-tail', 8, 14, TAIL), act: async t => { await menu(t, 'log-tail'); await t.page.getByRole('menuitem', { name: 'Change service' }).click() } },
      { id: 'LogTail-Pick-Docker', title: 'Picking a service in Docker', when: 'You change a local service. A Docker project can be read as a whole too.', ...of('log-tail', 8, 14, { option: 'local/shop/api' }), act: async t => { await menu(t, 'log-tail'); await t.page.getByRole('menuitem', { name: 'Change service' }).click() } },
      { id: 'LogTail-Pick-No-Match', title: 'Picking a service: no such name', when: 'You typed a name that isn’t there.', ...of('log-tail', 8, 14, TAIL), act: async t => { await menu(t, 'log-tail'); await t.page.getByRole('menuitem', { name: 'Change service' }).click(); await w(t, 'log-tail').locator('.log-find input').fill('refunds') } },
      { id: 'LogTail-Pick-Empty', title: 'Picking a service: nothing there', when: 'The namespace you chose holds no services.', ...of('log-tail', 8, 14, { option: 'prod-eu/search/api' }), act: async t => { await menu(t, 'log-tail'); await t.page.getByRole('menuitem', { name: 'Change service' }).click() } },
      { id: 'LogTail-Pick-Failed', title: 'Picking a service: not connected', when: 'The cluster you chose can’t be reached.', ...of('log-tail', 8, 14), act: async t => { await w(t, 'log-tail').getByRole('button', { name: 'Pick a service' }).click(); await w(t, 'log-tail').getByRole('button', { name: /^staging/ }).click() } },
      { id: 'LogTail-Pick-Refused', title: 'Not a service: toast', when: 'You typed a whole path that doesn’t name a service.', replies: { 'GET /v1/hub': beside('log-tail', 8, 14) }, act: async t => { await w(t, 'log-tail').getByRole('button', { name: 'Pick a service' }).click(); const find = w(t, 'log-tail').locator('.log-find input'); await find.fill('prod-eu/shop/Checkout API'); await w(t, 'log-tail').getByRole('button', { name: /^Open prod-eu/ }).click(); await t.page.locator('.toast').waitFor() } },
    ] },
    { id: 'diagrams', title: 'Diagrams', about: 'The newest drawing an agent made. Click it to open Diagrams.', code: ['screens/hub/widgets.tsx', 'screens/diagrams.tsx'], boards: [
      { id: 'Diagrams', title: 'The newest drawing', when: 'The widget is at its usual size.', ...of('diagrams', 5, 9), act: async t => { await readable(t); await t.page.locator('[data-testid=diagram-image]').waitFor() } },
      { id: 'Diagrams-Gone', title: 'The picture is gone', when: 'The file of the newest drawing was deleted.', clip: '[data-widget=diagrams]', replies: { 'GET /v1/hub': beside('diagrams', 5, 9), 'GET /v1/agents/*/diagrams/*/source': fail(404, 'That diagram is gone.'), 'GET /v1/agents/*/diagrams/*/image': fail(404, 'That diagram is gone.') } },
      { id: 'Diagrams-Broken', title: 'The picture can’t be drawn', when: 'The newest drawing has a broken source and its picture is gone too.', clip: '[data-widget=diagrams]', replies: { 'GET /v1/hub': beside('diagrams', 5, 9), 'GET /v1/agents/*/diagrams/*/source': ok({ kind: 'svg', source: 'flowchart' }), 'GET /v1/agents/*/diagrams/*/image': fail(404, 'That diagram is gone.') } },
    ] },
  ],
})

import { ok, fail, PENDING, NOW, go, min, counts, sample } from '../world.mjs'
import { busy, drafts, fill, layout, ticketView, tickets, monitors, watchers, reports } from './hub-data.mjs'

const HUB = go({ screen: 'hub' })
const NOT_READ = 'EACCES: permission denied, open \'/home/dev/.config/dominus/hub.json\''
const NOT_WRITTEN = 'ENOSPC: no space left on device, write'
const w = (t, type) => t.page.locator(`[data-widget=${type}]`)
const open = (t, type, name) => w(t, type).getByRole('button', { name }).first().click()
const edit = t => t.button('Edit layout').click()
const menu = async (t, type) => { await w(t, type).hover(); await w(t, type).locator('.hw-dots').click() }
const choose = async (t, type, name) => { await menu(t, type); await t.page.getByRole('menuitem', { name }).click() }
const PANEL = '.hub-peek'
const TOP = [232, 32, 1208, 220]
const WIDGETS = layout(['sessions', 0, 0, 5, 16], ['log-watchers', 0, 16, 5, 14], ['board', 5, 0, 8, 12], ['monitors', 5, 12, 8, 18], ['tickets', 13, 0, 5, 16], ['prs', 13, 16, 5, 14])
const withLogs = world => { world.replies['GET /v1/hub'] = WIDGETS }
const drag = async (t, from, dx, dy) => {
  const b = await from.boundingBox()
  const x = b.x + b.width / 2, y = b.y + b.height / 2
  await t.page.mouse.move(x, y)
  await t.page.mouse.down()
  await t.page.mouse.move(x + dx / 2, y + dy / 2, { steps: 4 })
  await t.page.mouse.move(x + dx, y + dy, { steps: 4 })
}

const host = (x, forge, o) => {
  const b = x.replies['GET /v1/prs'].body
  b.hosts = b.hosts.map(h => (h.forge === forge ? { ...h, isOk: false, ...o } : h))
  if (o.why !== 'limited') b.prs = b.prs.filter(p => p.forge !== forge)
  x.replies['GET /v1/logins'] = ok({ logins: [{ cli: 'gh', host: 'github.com', state: 'out', account: '', source: 'env', envVar: 'GH_TOKEN', missingScopes: [], err: '', at: 0, argv: [], command: '', scopesArgv: [], install: '', isEnterprise: false }] })
}
const TOAST = '.toast'
const started = async t => { await t.page.locator('.hub-start-pr input').last().check(); await t.page.getByRole('complementary').getByRole('button', { name: 'Add monitor' }).click(); await t.page.locator(TOAST).waitFor() }
const watchPipe = async t => { await t.page.getByLabel('Pipeline to watch').fill('gitlab.acme.dev/platform/billing@main'); await t.button('Add monitor').click(); await t.page.locator(TOAST).waitFor() }
const startWatcher = async t => { await t.page.getByLabel('What should I watch?').fill('Tell me if uploads slow down in production'); await t.button('Add watcher', { exact: true }).click(); await t.page.locator(TOAST).waitFor() }

export default {
  id: 'hub', name: 'Hub', prefix: 'Hub', hash: HUB, world: fill,
  sections: [
    {
      id: 'screen', title: 'The Hub', about: 'One page of widgets that shows everything your agents, pull requests, tickets and logs are doing. Open it from the sidebar.',
      code: ['screens/hub/screen.tsx', 'screens/hub/fill.ts', 'hub.css'],
      boards: [
        { id: 'Wide', title: 'The starting layout, filled', when: 'You open the Hub and have never changed its layout.', world: busy },
        { id: 'Narrow', title: 'Narrow window, twelve columns', when: 'The space for widgets is under 900 pixels wide, so the Hub uses its second layout.', size: [1060, 860] },
        { id: 'Stacked', title: 'Its own small window, one column', when: 'The Hub is in its own window and there is less than 640 pixels for widgets.', size: [600, 900], hash: 'pop/page/hub' },
        { id: 'Loading', title: 'Reading the layout', when: 'The saved layout has not been read yet, and the counts of failed pipelines are not in.', replies: { 'GET /v1/hub': PENDING, 'GET /v1/pipelines': PENDING } },
        { id: 'Empty', title: 'No widgets at all', when: 'You removed every widget.', replies: { 'GET /v1/hub': layout() } },
        { id: 'Read-Failed', title: 'The layout couldn’t be read', when: 'The file with the saved layout can’t be opened.', replies: { 'GET /v1/hub': fail(500, NOT_READ) } },
        { id: 'Unreadable', title: 'The saved layout is damaged', when: 'The file with the saved layout isn’t a Hub layout, so the starting one is shown.', replies: { 'GET /v1/hub': ok({ ...sample('hub'), isDefault: true, isUnreadable: true }) } },
      ],
    },
    {
      id: 'edit', title: 'Change the layout', about: 'Edit layout lets you move, resize, add and remove widgets. Every change is saved at once.',
      code: ['screens/hub/screen.tsx', 'screens/hub/frame.tsx', '../../../backend/services/hub/layout.ts'],
      boards: [
        { id: 'Edit', title: 'Editing the layout', when: 'You clicked Edit layout.', act: edit },
        { id: 'Edit-Focus', title: 'Moving it with the keyboard', when: 'You tabbed to the grip of Pipelines. The arrow keys move the widget, and Shift with them resizes it.', crop: [232, 262, 360, 190], act: async t => { await edit(t); await t.page.keyboard.press('Shift'); await w(t, 'pipelines').locator('.hw-grip').focus() } },
        { id: 'Edit-Menu', title: 'The ⋯ menu while editing', when: 'You clicked ⋯ on Monitors while editing. It can’t add one now.', hover: true, crop: [1096, 462, 344, 280], act: async t => { await edit(t); await w(t, 'monitors').locator('.hw-dots').click() } },
        { id: 'Edit-Move', title: 'Moving a widget', when: 'You hold the top of Approvals and drag it to the right.', hover: true, act: async t => { await edit(t); await drag(t, w(t, 'approvals').locator('.hw-head'), 660, 120) } },
        { id: 'Edit-Resize', title: 'Making a widget bigger', when: 'You hold the corner of Pipelines and drag it down and to the right.', hover: true, act: async t => { await edit(t); await drag(t, w(t, 'pipelines').locator('.hw-pull'), 210, 90) } },
        { id: 'Edit-Smallest', title: 'A widget at its smallest size', when: 'You hold the corner of Approvals and can’t make it any smaller, so its size turns orange.', hover: true, act: async t => { await edit(t); await drag(t, w(t, 'approvals').locator('.hw-pull'), -260, -200) } },
        { id: 'Edit-Add', title: 'The Add a widget list', when: 'You clicked Add a widget while editing.', act: async t => { await edit(t); await t.button('Add a widget').click() } },
        { id: 'Edit-Add-Full', title: 'The Hub is full', when: 'The Hub already holds 40 widgets, the most it can.', world: x => { x.replies['GET /v1/hub'] = layout(...Array.from({ length: 40 }, (_, i) => [['todo', 'notes', 'prs', 'drafts'][i % 4], (i % 4) * 4, Math.floor(i / 4) * 4, 4, 4, { id: `n${i}` }])) }, act: async t => { await edit(t); await t.button('Add a widget').click() } },
        { id: 'Edit-Added', title: 'A widget was added', when: 'You added Todo. It goes to the first free spot, and Undo takes it back.', act: async t => { await edit(t); await t.button('Add a widget').click(); await t.button('Add Todo').click(); await t.page.locator('.hub-scroll').evaluate(el => { el.scrollTop = 160 }) } },
        { id: 'Edit-Removed', title: 'Widget removed, with Undo', when: 'You removed Notes while editing. The notice stays for 8 seconds.', act: async t => { await edit(t); await t.button('Remove Notes').click() } },
        { id: 'Edit-Reset', title: 'Back to the starting layout', when: 'You clicked Reset on a layout of your own. It asks nothing, and Undo brings your layout back.', world: withLogs, act: async t => { await edit(t); await t.button('Reset').click() } },
        { id: 'Save-Failed', title: 'The layout couldn’t be saved', when: 'You changed the layout and the disk is full.', replies: { 'PUT /v1/hub': fail(500, NOT_WRITTEN) }, act: async t => { await edit(t); await t.button('Remove Notes').click(); await t.page.locator('.hub > .banner').waitFor(); await t.page.locator('.toast').getByRole('button').waitFor() } },
        { id: 'Save-Failed-Away', title: 'Not saved, after you left: toast', when: 'You left the Hub before its last change was saved, and the save then failed.', world: x => { const gate = new Promise(r => { x.answer = r }); x.replies['PUT /v1/hub'] = () => gate.then(() => fail(500, NOT_WRITTEN)) }, act: async t => { await choose(t, 'notes', 'Remove from Hub'); await t.nav('todo'); await t.page.locator('.hub').waitFor({ state: 'detached' }); await t.settle(300); t.w.answer(); await t.page.locator('.toast').waitFor() } },
      ],
    },
    {
      id: 'widget', title: 'A widget and its menu', about: 'Every widget has the same frame. Its name opens the full screen, and its ⋯ menu holds its choices.',
      code: ['screens/hub/frame.tsx'],
      boards: [
        { id: 'Menu', title: 'The ⋯ menu with choices', when: 'You clicked ⋯ on Sessions.', hover: true, act: t => menu(t, 'sessions') },
        { id: 'Menu-Action', title: 'The ⋯ menu with its own action', when: 'You clicked ⋯ on Monitors, which can also add one.', hover: true, crop: [1096, 462, 344, 280], act: t => menu(t, 'monitors') },
        { id: 'Hover', title: 'Pointing at a widget', when: 'The ⋯ button shows only while you point at a widget, and the row under the pointer lights up.', hover: true, crop: [1096, 462, 344, 180], act: t => w(t, 'monitors').locator('.hw-r').nth(1).hover() },
        { id: 'Removed', title: 'Removed from its menu', when: 'You chose Remove from Hub. The others grow to fill the gap.', act: t => choose(t, 'notes', 'Remove from Hub') },
        { id: 'Crashed', title: 'A widget that stopped', when: 'A widget hit an error it can’t handle. The others keep working.', world: x => { x.replies['GET /v1/prs'].body.prs[1].pipeline = null } },
      ],
    },
    {
      id: 'panel', title: 'The side panel', about: 'Clicking a row opens it in a panel over the Hub. Escape or a click outside closes it.',
      code: ['screens/hub/panel.tsx', 'screens/hub/peek.ts'], world: withLogs,
      boards: [
        { id: 'Panel-Session', title: 'A session: Terminal tab', when: 'You clicked a session.', act: async t => { await open(t, 'sessions', 'Open Slow CSV export'); await t.settle(500) } },
        { id: 'Panel-Changes', title: 'A session: Changes tab', when: 'You switched to Changes in the panel.', act: async t => { await open(t, 'sessions', 'Open Retry failed checkouts'); await t.page.getByRole('tab', { name: /Changes/ }).click(); await t.settle(600) } },
        { id: 'Panel-Session-Gone', title: 'The session has ended', when: 'The session ended while its panel was open.', act: async t => { await open(t, 'sessions', 'Open Slow CSV export'); const s = t.w.snapshot; s.agents = s.agents.filter(a => a.id !== 'a-export'); s.counts = counts(s.agents, { proposals: s.proposals.length, notes: s.notes.length }); await t.snapshot() } },
        { id: 'Panel-Narrow', title: 'A panel in the smallest window', when: 'The window is 960 by 600 pixels, the smallest it goes. The panel covers three quarters of the Hub.', size: [960, 600], act: t => open(t, 'tickets', /Open ENG-412/) },
        { id: 'Panel-Approval', title: 'An approval', when: 'You clicked an approval.', replies: { 'GET /v1/hub': ok(sample('hub')) }, act: async t => { await open(t, 'approvals', /Address review/); await t.settle(600) } },
        { id: 'Panel-Note', title: 'A note', when: 'You clicked a note.', replies: { 'GET /v1/hub': ok(sample('hub')) }, act: t => open(t, 'notes', /Open PR #226/) },
        { id: 'Panel-Ticket', title: 'A ticket', when: 'You clicked a ticket.', act: t => open(t, 'tickets', /Open ENG-412/) },
        { id: 'Panel-Ticket-Reading', title: 'A ticket: reading the board', when: 'The board has not been read for the panel yet.', crop: TOP, act: async t => { t.reply('GET /v1/tickets', PENDING); await open(t, 'tickets', /Open ENG-412/) } },
        { id: 'Panel-Ticket-Gone', title: 'A ticket that left the board', when: 'The ticket was moved off the board while its panel was open.', crop: TOP, act: async t => { t.reply('GET /v1/tickets', ok(ticketView({ tickets: tickets().filter(x => x.key !== 'ENG-412') }))); await open(t, 'tickets', /Open ENG-412/) } },
        { id: 'Panel-Ticket-Failed', title: 'A ticket: the board couldn’t be read', when: 'Reading the board for the panel failed.', act: async t => { t.reply('GET /v1/tickets', fail(500, 'Something went wrong')); await open(t, 'tickets', /Open ENG-412/) } },
        { id: 'Panel-Monitor', title: 'A monitor', when: 'You clicked a monitor.', act: async t => { await open(t, 'monitors', /Open acme\/api #231/); await t.settle(500) } },
        { id: 'Panel-Monitor-Reading', title: 'A monitor: reading it', when: 'The monitors have not been read for the panel yet.', crop: TOP, act: async t => { t.reply('GET /v1/monitors', PENDING); await open(t, 'monitors', /Open acme\/api #231/) } },
        { id: 'Panel-Monitor-Gone', title: 'A monitor that is gone', when: 'The monitor ended and left the list while its panel was open.', crop: TOP, act: async t => { t.reply('GET /v1/monitors', ok({ monitors: monitors().slice(0, 1) })); await open(t, 'monitors', /Open acme\/api #231/) } },
        { id: 'Panel-Monitor-Failed', title: 'The monitors couldn’t be read', when: 'Reading the monitors for the panel failed.', crop: TOP, act: async t => { t.reply('GET /v1/monitors', fail(500, 'Something went wrong')); await open(t, 'monitors', /Open acme\/api #231/) } },
        { id: 'Panel-Watcher', title: 'A log watcher', when: 'You clicked a log watcher.', act: async t => { await open(t, 'log-watchers', 'Open Checkout errors'); await t.settle(500) } },
        { id: 'Panel-Watcher-Reading', title: 'A log watcher: reading it', when: 'The watchers have not been read for the panel yet.', crop: TOP, act: async t => { t.reply('GET /v1/watchers', PENDING); await open(t, 'log-watchers', 'Open Checkout errors') } },
        { id: 'Panel-Watcher-Gone', title: 'A log watcher that is gone', when: 'The watcher was cleared away while its panel was open.', crop: TOP, act: async t => { t.reply('GET /v1/watchers', ok({ watchers: watchers().slice(1), reports: reports().slice(1), limit: 10 })); await open(t, 'log-watchers', 'Open Checkout errors') } },
        { id: 'Panel-Watcher-Failed', title: 'The watchers couldn’t be read', when: 'Reading the watchers for the panel failed.', crop: TOP, act: async t => { t.reply('GET /v1/watchers', fail(500, 'Something went wrong')); await open(t, 'log-watchers', 'Open Checkout errors') } },
        { id: 'Panel-Crashed', title: 'A panel that stopped', when: 'What the panel shows hit an error it can’t handle.', crop: TOP, replies: { 'GET /v1/tickets/*/details': ok({ details: { description: 'Text' }, err: null }) }, act: t => open(t, 'tickets', /Open ENG-412/) },
      ],
    },
    {
      id: 'add-monitor', title: 'Add a monitor', about: 'Starts a monitor on pull requests or one pipeline without leaving the Hub. Open it from the ⋯ menu of Monitors.',
      code: ['screens/hub/add.tsx', 'screens/monitor-attach.tsx'], world: withLogs, act: t => choose(t, 'monitors', 'Add a monitor'),
      boards: [
        { id: 'Monitor', title: 'Pull requests without a monitor', when: 'You chose Add a monitor.' },
        { id: 'Monitor-Reviewer', title: 'The ones you review', when: 'You switched to Reviewer.', clip: PANEL, size: [1440, 520], act: t => t.page.getByText(/^Reviewer/).click() },
        { id: 'Monitor-Picked', title: 'Two pull requests picked', when: 'You ticked two pull requests.', act: async t => { await t.page.locator('.hub-start-pr input').first().waitFor(); for (const x of await t.page.locator('.hub-start-pr input').all()) await x.check() } },
        { id: 'Monitor-Starting', title: 'Starting the monitor', when: 'You pressed Add monitor, so the button waits for the answer.', clip: PANEL, replies: { 'POST /v1/monitors/pr': PENDING }, act: async t => { await t.page.locator('.hub-start-pr input').last().check(); await t.page.getByRole('complementary').getByRole('button', { name: 'Add monitor' }).click() } },
        { id: 'Monitor-Pipeline', title: 'A pipeline to watch', when: 'You typed a project and a branch.', clip: PANEL, size: [1440, 520], act: t => t.page.getByLabel('Pipeline to watch').fill('gitlab.acme.dev/platform/billing@main') },
        { id: 'Monitor-None', title: 'Every pull request has a monitor', when: 'You switched to Reviewer, and all of those are watched.', clip: PANEL, size: [1440, 520], world: x => { for (const p of x.replies['GET /v1/prs'].body.prs) if (p.review) p.monitorKey = 'a-mon-128:b1' }, act: t => t.page.getByText(/^Reviewer/).click() },
        { id: 'Monitor-No-Match', title: 'The filter matches nothing', when: 'You typed a filter that no pull request fits.', clip: PANEL, size: [1440, 520], act: t => t.page.getByLabel('Filter PRs').fill('invoice') },
        { id: 'Monitor-Empty', title: 'No pull requests', when: 'You have no open pull requests.', clip: PANEL, size: [1440, 520], world: x => { const b = x.replies['GET /v1/prs'].body; b.prs = b.prs.filter(p => !p.mine) } },
        { id: 'Monitor-Reading', title: 'Reading your pull requests', when: 'Dominus has just started and your pull requests are being read.', clip: PANEL, size: [1440, 520], world: x => { const b = x.replies['GET /v1/prs'].body; b.prs = []; b.isRefreshing = true } },
        { id: 'Monitor-Failed', title: 'The pull requests couldn’t be read', when: 'Reading your pull requests failed.', clip: PANEL, size: [1440, 520], replies: { 'GET /v1/prs': fail(500, 'Something went wrong') } },
        { id: 'Monitor-Host', title: 'Not logged in to a host', when: 'GitLab turned the login down, so its pull requests are missing.', clip: PANEL, size: [1440, 520], world: x => { const b = x.replies['GET /v1/prs'].body; b.hosts = [b.hosts[0], { ...b.hosts[1], isOk: false, why: 'auth', err: 'HTTP 401' }]; b.prs = b.prs.filter(p => p.forge === 'gh'); x.replies['GET /v1/logins'] = ok({ logins: [] }) } },
        { id: 'Monitor-Host-Missing', title: 'The host’s tool isn’t installed', when: 'Dominus reads GitLab with glab, and glab isn’t there.', clip: PANEL, size: [1440, 520], world: x => host(x, 'gl', { why: 'missing', err: 'glab: not found' }) },
        { id: 'Monitor-Host-Limited', title: 'GitHub asks to wait', when: 'GitHub limits how often it can be read, so what was read before stays.', clip: PANEL, size: [1440, 520], world: x => host(x, 'gh', { why: 'limited', err: 'HTTP 429', at: min(12) }) },
        { id: 'Monitor-Host-Unread', title: 'A host couldn’t be read', when: 'GitLab didn’t answer.', clip: PANEL, size: [1440, 520], world: x => host(x, 'gl', { why: 'failed', err: 'HTTP 502 Bad Gateway' }) },
        { id: 'Monitor-Host-Token', title: 'GitHub refused an exported token', when: 'A token from your shell is used in place of a login, and GitHub turned it down.', clip: PANEL, size: [1440, 520], world: x => host(x, 'gh', { why: 'auth', err: 'HTTP 401' }) },
        { id: 'Monitor-Started', title: 'Monitor started: toast', when: 'You started a monitor, so the panel closed.', replies: { 'POST /v1/monitors/pr': ok({ isOk: true, message: 'Started a monitor on web #552; it shows here once it’s watching'.replace('’', "'") }) }, act: async t => { await t.page.locator('.hub-start-pr input').last().check(); await t.page.getByRole('complementary').getByRole('button', { name: 'Add monitor' }).click(); await t.page.locator('.toast').waitFor() } },
        { id: 'Monitor-Refused', title: 'Not a pipeline: toast', when: 'You asked to watch something that isn’t a pipeline link or a project and branch.', replies: { 'POST /v1/monitors/pipeline': fail(422, 'Paste a pipeline URL, or project@ref') }, act: async t => { await t.page.getByLabel('Pipeline to watch').fill('the release'); await t.button('Add monitor').click(); await t.page.locator('.toast').waitFor() } },
        { id: 'Monitor-Start-Failed', title: 'The monitor didn’t start: toast', when: 'The agent that would watch couldn’t be started.', clip: TOAST, replies: { 'POST /v1/monitors/pr': ok({ isOk: false, message: "Couldn’t start web #552 (Couldn’t start claude: no space left on device)" }) }, act: started },
        { id: 'Monitor-Watched', title: 'It has one already: toast', when: 'A monitor was started on the pull request somewhere else.', clip: TOAST, replies: { 'POST /v1/monitors/pr': fail(409, 'A monitor already watches that PR: open it in Running') }, act: started },
        { id: 'Monitor-Pipeline-Started', title: 'Pipeline monitor started: toast', when: 'You started a monitor on a pipeline.', clip: TOAST, replies: { 'POST /v1/monitors/pipeline': ok({ isOk: true, message: "Started a pipeline monitor on platform/billing main; it shows here once it’s watching" }) }, act: watchPipe },
        { id: 'Monitor-Pipeline-Failed', title: 'Pipeline monitor failed: toast', when: 'The agent that would watch the pipeline couldn’t be started.', clip: TOAST, replies: { 'POST /v1/monitors/pipeline': ok({ isOk: false, message: "Couldn’t start a monitor on platform/billing main: Couldn’t start claude: no space left on device" }) }, act: watchPipe },
      ],
    },
    {
      id: 'add-watcher', title: 'Add a log watcher', about: 'Starts an agent that reads logs and reports what it finds. Open it from the ⋯ menu of Log watchers.',
      code: ['screens/hub/add.tsx', 'screens/logs/menus.tsx'], world: withLogs, act: t => choose(t, 'log-watchers', 'Add a watcher'),
      boards: [
        { id: 'Watcher', title: 'What should it watch?', when: 'You chose Add a watcher.' },
        { id: 'Watcher-Starting', title: 'Starting the watcher', when: 'You pressed Add watcher and the agent is being started.', clip: PANEL, size: [1440, 520], replies: { 'POST /v1/watchers': PENDING }, act: async t => { await t.page.getByLabel('What should I watch?').fill('Tell me if uploads slow down in production'); await t.button('Add watcher', { exact: true }).click() } },
        { id: 'Watcher-Started', title: 'The watcher started: toast', when: 'The watcher runs, so the panel now shows it.', replies: { 'POST /v1/watchers': ok({ isOk: true, message: 'Watching: Tell me if uploads slow down', jobId: 'job-w9', name: 'w9' }) }, act: async t => { t.reply('GET /v1/watchers', ok({ watchers: [{ ...watchers()[3], id: 'w9', jobId: 'job-w9', prompt: 'Tell me if uploads slow down in production', name: 'Tell me if uploads slow down', reads: [], startedAt: NOW, agentId: 'a-w9', say: 'Looking into something', doing: '' }, ...watchers()], reports: reports(), limit: 10 })); t.w.snapshot.agents.push({ ...t.w.snapshot.agents.find(a => a.id === 'a-w-checkout'), id: 'a-w9', jobId: 'job-w9', title: 'watch Tell me if uploads slow down', state: 'working', cmd: 'Finding which logs to read', since: NOW, stateSince: NOW, last: undefined }); await t.snapshot(); await startWatcher(t); await t.page.locator('.log-one').waitFor() } },
        { id: 'Watcher-Limit', title: 'Too many watchers: toast', when: 'Ten watchers are running, the most that Settings allows.', replies: { 'POST /v1/watchers': ok({ isOk: false, tone: 'info', message: '10 watchers are running, the most Settings allows: stop one, or raise the limit' }) }, act: async t => { await t.page.getByLabel('What should I watch?').fill('Tell me if uploads slow down in production'); await t.button('Add watcher', { exact: true }).click(); await t.page.locator('.toast').waitFor() } },
        { id: 'Watcher-Failed', title: 'The watcher didn’t start: toast', when: 'The agent that would watch couldn’t be started.', clip: TOAST, replies: { 'POST /v1/watchers': ok({ isOk: false, message: "Couldn’t start claude: no space left on device" }) }, act: startWatcher },
      ],
    },
    {
      id: 'add-ticket', title: 'Create a ticket', about: 'Asks an agent to write a ticket draft. Open it from the ⋯ menu of Tickets, Ticket board or Drafts.',
      code: ['screens/hub/add.tsx', 'screens/drafts.tsx'], world: withLogs, act: t => choose(t, 'tickets', 'Create ticket'),
      boards: [
        { id: 'Ticket', title: 'What should the ticket do?', when: 'You chose Create ticket.' },
        { id: 'Ticket-Busy', title: 'Starting the draft', when: 'You pressed Write draft, so the button waits for the answer.', clip: PANEL, size: [1440, 520], replies: { 'POST /v1/tickets/drafts': PENDING }, act: async t => { await t.page.getByRole('textbox', { name: 'Describe the ticket' }).fill('Limit exports per tenant'); await t.button('Write draft').click() } },
        { id: 'Ticket-Written', title: 'Writing the draft: toast', when: 'You pressed Write draft, so the panel closed.', replies: { 'POST /v1/tickets/drafts': { ...ok(drafts()[1]), status: 201 } }, act: async t => { await t.page.getByRole('textbox', { name: 'Describe the ticket' }).fill('Limit exports per tenant'); await t.button('Write draft').click(); await t.page.locator('.toast').waitFor() } },
        { id: 'Ticket-Refused', title: 'The draft didn’t start: toast', when: 'The agent that writes the draft couldn’t be started.', clip: TOAST, replies: { 'POST /v1/tickets/drafts': fail(409, "Couldn’t start claude: no space left on device") }, act: async t => { await t.page.getByRole('textbox', { name: 'Describe the ticket' }).fill('Limit exports per tenant'); await t.button('Write draft').click(); await t.page.locator(TOAST).waitFor() } },
      ],
    },
  ],
}

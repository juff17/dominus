import { min, hour, ok, fail, PENDING, go } from '../world.mjs'
import * as L from './logs-data.mjs'
const { W, R, ENDED } = L
const one = id => go({ screen: 'logs', tab: 'watchers', id })
const V = 'screens/logs/watchers.tsx', M = 'logs.css', RP = 'screens/logs/reports.ts', C = 'screens/logs/chat.tsx', B = 'backend/services/logs/watchers.ts'
const list = (watchers, reports = [], change = {}) => w => L.withWatchers(w, { watchers, reports, change })
const SAID = [
  '\x1b[32m●\x1b[0m dominus - search_logs \x1b[2m(place: "prod/shop/checkout-worker", level: "error")\x1b[0m',
  '  \x1b[2m⎿  3 lines\x1b[0m',
  '\x1b[32m●\x1b[0m dominus - update_report \x1b[2m(reportId: "r31")\x1b[0m',
  '  \x1b[2m⎿  Updated r31\x1b[0m',
  '\x1b[32m●\x1b[0m Bash(dominus-watch-logs hub wchk01)',
  '  \x1b[2m⎿  Running in the background\x1b[0m',
  '',
  '● tq7zz was killed again, so I added it to the report. Watching again.',
  '',
  '> ',
].join('\n')
const pty = w => { w.pty = SAID }
const chatShut = w => { w.storage.local['dominus.logs.watcherChat'] = 'shut' }
const checkoutReports = { reports: Object.values(R).map(r => (r.id === 'r31' ? { ...r, isSeen: true } : r.id === 'r33' ? { ...r, isSeen: false } : r)) }
const prompt = t => t.page.getByRole('textbox', { name: 'What should I watch?' })
const start = async t => { await prompt(t).fill('Tell me if refunds start to fail in prod.'); await t.button('Add watcher', { exact: true }).click() }
const TOAST = { clip: '[data-testid=toast]' }
const stopIt = async t => { await t.button('Stop agent').click(); await t.page.getByRole('alertdialog').getByRole('button', { name: 'Stop' }).click(); await t.page.getByTestId('toast').waitFor() }
const sayNo = (message, key = 'POST /v1/watchers') => ({ [key]: ok({ isOk: false, message }) })
const LONG = { ...W.checkout, name: 'Checkout, payment and refund errors, all', prompt: 'Tell me if checkouts, payments or refunds start to fail anywhere in prod, how many customers notice, and whether it began with a rollout.', reads: ['prod/shop/checkout-worker', 'prod/shop/api', 'prod/orders-ledger-and-reconciliation-services/nightly-orders-ledger-reconciliation-retry-worker'] }
const full = [...Object.values(W).slice(0, 7), ...['Login failures', 'Email bounces', 'Cart totals'].map((name, i) => L.watcher({ id: `wmor1${i}`, name, reads: ['prod/shop/api'], startedAt: hour(6 + i) }))]

export default {
  id: 'logs-watchers', name: 'Logs: watchers', prefix: 'LogsW', hash: go({ screen: 'logs', tab: 'watchers' }), world: w => { L.base(w); L.withWatchers(w); pty(w) },
  sections: [
    {
      id: 'overview', title: 'Overview', about: 'What every watcher found, the things that need you first. The list on the left holds the watchers themselves.', code: [V, RP, M],
      boards: [
        { id: 'Overview', title: 'One thing needs you', when: 'A watcher found a problem, and another one found things worth knowing.' },
        { id: 'Several', title: 'Two things need you', when: 'Two watchers found problems with different causes.', world: list([W.checkout, { ...W.web, mood: 'needs', doing: '', say: 'Needs you', newest: 'r40' }, W.invoices], [R.memory, L.report({ id: 'r40', watcherId: 'wweb03', watcher: 'Web rollout', isSeen: false, title: 'The web rollout is stuck', why: 'The two new pods cannot pull their image. The old ones still serve every page.', next: 'Push the image web:4.7.0, or roll back.', services: ['prod/shop/web'], at: min(6) }), R.fine]) },
        { id: 'Quiet', title: 'Nothing needs you', when: 'Two watchers run. One of them reported that all is well.', world: list([{ ...W.invoices }, { ...W.web, doing: '', mood: 'calm', say: 'All quiet' }], [R.fine]) },
        { id: 'Over', title: 'Nothing is watching', when: 'Every watcher has ended, and none left an open report.', world: list(ENDED, [R.nightly]) },
        { id: 'Empty', title: 'No watcher yet', when: 'You open Watchers for the first time.', world: list([]) },
        { id: 'Loading', title: 'Reading the watchers', when: 'The list has not arrived yet.', replies: { 'GET /v1/watchers': PENDING }, crop: [232, 32, 1208, 560] },
        { id: 'Failed', title: 'The watchers could not be read', when: 'Dominus answered with an error.', replies: { 'GET /v1/watchers': fail(500, 'Something went wrong') } },
        { id: 'Side', title: 'Watchers in every state', when: 'Ended is open, and the mouse is on a running watcher, which shows its stop button.', hover: true, crop: [232, 80, 1208, 700], world: list([W.checkout, W.blind, W.orders, W.web, W.invoices, W.held, W.fresh, ...ENDED], Object.values(R)), act: async t => { await t.button(/^Ended/).click(); await t.page.locator('.log-item').filter({ hasText: 'Invoice rounding' }).hover() } },
        { id: 'Side-Ended', title: 'Every reason a watcher ended', when: 'Ended is open. Each row says why it stopped, or what it last reported.', crop: [232, 80, 1208, 700], world: list([W.invoices, ...L.REASONS], [R.fine]), act: t => t.button(/^Ended/).click() },
      ],
    },
    {
      id: 'reports', title: 'Reports on the overview', about: 'A report that needs you is a whole card. The others are rows that open.', code: [V, RP, 'backend/services/logs/reports.ts'],
      boards: [
        { id: 'Report-Row', title: 'A row opened', when: 'You clicked a report under Worth knowing.', act: async t => { await t.button(/^The order list is slower/).click(); await t.page.locator('.log-scroll').evaluate(el => el.scrollTo(0, 1e6)); await t.settle(200) } },
        { id: 'Report-Card', title: 'A card with every update', when: 'You clicked “Show 2 more”. Another watcher found the same cause, so it is on the same card.', clip: '.log-card', act: t => t.button('Show 2 more').click() },
        { id: 'Report-Gone', title: 'The report is gone: toast', when: 'You clicked Done on a report that was already cleared away.', replies: { 'PATCH /v1/reports/*': fail(404, 'That report is gone') }, act: t => t.page.locator('.log-card').getByRole('button', { name: 'Done' }).click() },
      ],
    },
    {
      id: 'one', title: 'One watcher', about: 'Its reports are on top and its chat is below. You reply to a report by writing in that chat.', code: [V, C, 'split.tsx', B], hash: one('wchk01'), world: w => { L.withWatchers(w, checkoutReports) },
      boards: [
        { id: 'One', title: 'Reports, with the chat open', when: 'You clicked a watcher, or Reply on one of its reports.' },
        { id: 'One-Reports', title: 'Every kind of report, chat folded', when: 'You folded the chat. Reports here are unread, read, done, or replaced by a newer one.', world: chatShut, act: async t => { await t.button(/^Checkout workers run out/).click(); await t.button(/^Workers could not reach/).click() } },
        { id: 'One-Chat', title: 'Only the chat', when: 'You gave the chat the whole pane. The reports fold to one line.', act: t => t.button('Chat only').click() },
        { id: 'One-Long', title: 'Long names and texts', when: 'The name, the report and the places are as long as they can be.', world: w => { L.withWatchers(w, { watchers: [LONG, W.invoices], reports: [{ ...R.memory, isSeen: true, title: 'Checkouts, payments and refunds all fail for customers with more than 200 items', why: 'Every worker that takes such an order loads all of its items at once, with their prices, taxes and stock, and runs past its memory limit. Kubernetes then kills it, the order goes back in line, and the next worker fails the same way. So far 14 orders went around like this, and each one held up the orders behind it for about 40 seconds.', next: 'Raise the memory limit of checkout-worker to 1 GB now, then load the items of an order in pages of 50 and drop each page once it is charged.' }, R.fine] }) }, act: t => t.button('Details').click() },
        { id: 'One-Details', title: 'Details beside the reports', when: 'You clicked Details.', act: t => t.button('Details').click() },
        { id: 'One-New', title: 'Just started', when: 'It is working out which logs to read.', hash: one('wnew09'), world: w => { L.withWatchers(w, { watchers: [{ ...W.fresh, agentId: 'a-wnew09', say: 'Looking into something' }, W.invoices], reports: [R.fine], change: { wnew09: { state: 'working', cmd: 'service_status(prod)', last: undefined } } }); w.pty = '\x1b[32m●\x1b[0m dominus - service_status \x1b[2m(place: "prod")\x1b[0m\n  \x1b[2m⎿  4 namespaces\x1b[0m\n\n\x1b[38;5;173m✻\x1b[0m Finding the refund service… \x1b[2m(8s)\x1b[0m\n\n> ' }, act: t => t.button('Details').click() },
        { id: 'One-Until', title: 'Runs until a time', when: 'You gave it four hours when you started it.', hash: one('wweb03'), crop: [232, 32, 1208, 560], world: chatShut, act: t => t.button('Details').click() },
        { id: 'One-Held', title: 'Waiting for trust', when: 'Claude does not trust its folder yet, so its session has not started.', hash: one('whld10'), world: list([W.held, W.invoices], [R.fine]) },
        { id: 'One-Blind', title: 'It cannot read a service', when: 'The cluster stopped answering. It tries again by itself.', hash: one('wstg08'), world: list([W.blind, W.invoices], [R.fine]) },
        { id: 'One-Session', title: 'Its session is stopped', when: 'The agent behind it was stopped a moment ago.', hash: one('winv04'), world: list([{ ...W.invoices, mood: 'busy', say: 'Not watching yet' }, W.orders], [R.fine, R.slow], { winv04: { isStopped: true, state: 'idle' } }) },
        { id: 'One-Restarted', title: 'Restarted: toast', when: 'You clicked Restart.', ...TOAST, hash: one('winv04'), world: list([W.invoices], [R.fine], { winv04: { isStopped: true, state: 'idle' } }), replies: { 'POST /v1/agents/*/restart': ok({ isOk: true, message: 'Restarted watch Invoice rounding' }) }, act: async t => { await t.button('Restart').click(); await t.page.getByTestId('toast').waitFor() } },
        { id: 'One-NotRestarted', title: 'Not restarted: toast', when: 'You clicked Restart and its old session was gone.', ...TOAST, hash: one('winv04'), world: list([W.invoices], [R.fine], { winv04: { isStopped: true, state: 'idle' } }), replies: sayNo('Couldn’t restart watch Invoice rounding: No job found with id job-winv04', 'POST /v1/agents/*/restart'), act: async t => { await t.button('Restart').click(); await t.page.getByTestId('toast').waitFor() } },
        { id: 'One-Ended', title: 'A watcher that ended', when: 'It ran until the time you gave it. Its reports stay for 30 days.', hash: one('wold05'), act: t => t.button('Details').click() },
        { id: 'One-Failed', title: 'A watcher that failed', when: 'Its session ended again and again, so it was given up.', hash: one('wsrc07') },
      ],
    },
    {
      id: 'start', title: 'Start a watcher', about: 'Say what to look for at the bottom of the overview, and for how long.', code: ['screens/logs/menus.tsx', V, 'backend/daemon/watchers.ts'],
      boards: [
        { id: 'Start-Until', title: 'How long it runs', when: 'You wrote what to watch and opened the time list.', act: async t => { await prompt(t).fill('Tell me if refunds start to fail in prod.'); await t.page.getByRole('combobox', { name: 'How long' }).click() } },
        { id: 'Start-Busy', title: 'Starting', when: 'You clicked Add watcher and its agent is on the way up.', crop: [232, 680, 1208, 220], replies: { 'POST /v1/watchers': PENDING }, act: start },
        { id: 'Started', title: 'Started: toast', when: 'Its agent is up. The app goes to the new watcher.', ...TOAST, replies: { 'POST /v1/watchers': ok({ isOk: true, message: 'Watching: Tell me if refunds start', jobId: 'job-wchk01', name: 'wchk01' }) }, act: async t => { await start(t); await t.page.getByTestId('toast').waitFor() } },
        { id: 'Start-Limit', title: 'As many as Settings allows: toast', when: 'Ten watchers already run, and you started one more.', world: list(full, Object.values(R)), replies: { 'POST /v1/watchers': ok({ isOk: false, tone: 'info', message: '10 watchers are running, the most Settings allows: stop one, or raise the limit' }) }, act: start },
        { id: 'Start-Failed', title: 'The folder is not trusted: toast', when: 'Claude does not trust the folder watchers start in.', ...TOAST, replies: { 'POST /v1/watchers': ok({ isOk: false, message: 'Claude doesn’t trust ~/projects yet. Trust it on the Board to start watch Tell me if refunds start' }) }, act: start },
        { id: 'Start-NoClaude', title: 'Claude could not start: toast', when: 'The claude command was not found.', ...TOAST, replies: sayNo('Couldn’t start claude: spawn claude ENOENT'), act: start },
        { id: 'Start-Ended', title: 'It ended while it started: toast', when: 'Its session closed before it began to watch.', ...TOAST, replies: sayNo('It ended while it started'), act: start },
      ],
    },
    {
      id: 'stop', title: 'Stop a watcher', about: 'Stopping ends its agent. The reports stay.', code: [V, 'screens/session.tsx', B], hash: one('wchk01'), world: w => { L.withWatchers(w, checkoutReports) },
      boards: [
        { id: 'Stop', title: 'Stop: question', when: 'You clicked Stop agent.', act: t => t.button('Stop agent').click() },
        { id: 'Stop-Busy', title: 'Stop a busy watcher: question', when: 'Its agent is looking into something.', clip: '[role=alertdialog]', hash: one('wweb03'), world: w => { L.withWatchers(w, { change: { wweb03: { state: 'working', cmd: 'service_status(prod/shop/web)' } } }) }, act: t => t.button('Stop agent').click() },
        { id: 'Stopped', title: 'Stopped: toast', when: 'You confirmed. The watcher moves to Ended.', act: async t => { const gone = { ...W.checkout, state: 'stopped', mood: 'off', why: 'You stopped it', say: 'You stopped it', endedAt: min(0), agentId: null }; t.reply('POST /v1/agents/*/close', async () => { L.withWatchers(t.w, { watchers: [gone, W.orders, W.web, W.invoices, ...ENDED], reports: checkoutReports.reports }); t.reply('GET /v1/watchers', t.w.replies['GET /v1/watchers']); await t.snapshot(); return ok({ isOk: true, tone: 'ok', message: 'Stopped watch Checkout errors; claude attach job-wchk01 resumes it' }) }); await t.button('Stop agent').click(); await t.page.getByRole('alertdialog').getByRole('button', { name: 'Stop' }).click(); await t.page.getByTestId('toast').waitFor(); await t.settle(300) } },
        { id: 'Stop-Failed', title: 'Not stopped: toast', when: 'Claude could not end its session.', ...TOAST, replies: sayNo('Couldn’t close watch Checkout errors: No job found with id job-wchk01', 'POST /v1/agents/*/close'), act: stopIt },
        { id: 'Stop-Changed', title: 'It changed meanwhile: toast', when: 'The agent was opened in a tab while the question was up.', ...TOAST, replies: { 'POST /v1/agents/*/close': fail(409, 'That agent would now close another way: look again, then close it.') }, act: stopIt },
      ],
    },
    {
      id: 'narrow', title: 'Narrow windows', about: 'Both side columns get slimmer under 1180 pixels.', code: [M],
      boards: [
        { id: 'Narrow', title: 'Overview in a narrow window', when: 'The window is 1000 pixels wide.', size: [1000, 760], isShut: true },
        { id: 'Narrow-One', title: 'One watcher in a narrow window', when: 'Details is open in the same window.', size: [1000, 760], isShut: true, hash: one('wchk01'), act: t => t.button('Details').click() },
      ],
    },
  ],
}

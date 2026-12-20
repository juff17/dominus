import { PENDING, fail, go, min, ok } from '../world.mjs'
import { addStopped, busy, openable, proposal, proposalDetail, quiet, recount, report, todos, todoList, unanswered, watchers } from './shell-data.mjs'

const withOpenPr = w => {
  const p = proposal({ id: 'p-open', kind: 'open', status: 'pending', title: 'Open a PR for worktree-webhook-docs', agentId: 'a-docs', work: { repo: 'docs', forge: 'gh', mr: null, ticket: '', branch: 'worktree-webhook-docs', base: 'main', worktree: '', agent: 'API docs for webhooks' } })
  w.snapshot.proposals = [p]
  recount(w)
  w.setting('approvals.requireViewed', false)
  const head = '4be19c07a5d2f3b8', from = 'c81a2f60d9e7b415'
  w.replies['GET /v1/proposals/p-open'] = ok(proposalDetail(p, { body: 'Document the webhook events, with one example for each.', pr: { forge: 'gh', project: 'acme/docs', repo: 'docs', ref: 'worktree-webhook-docs' }, push: { branch: 'worktree-webhook-docs', remote: 'origin', lease: '', head, commits: [{ sha: head, subject: 'Document the webhook events', added: 7, removed: 0 }] }, open: { title: 'Document the webhook events', base: 'main', from } }))
  const page = ['# Webhooks', '', 'Each event is sent once and retried for a day.', '', '## invoice.paid', '', 'Sent when a customer pays an invoice.']
  const diff = `diff --git a/guides/webhooks.md b/guides/webhooks.md\nnew file mode 100644\n--- /dev/null\n+++ b/guides/webhooks.md\n@@ -0,0 +1,${page.length} @@\n${page.map(l => `+${l}`).join('\n')}\n`
  w.replies['GET /v1/proposals/p-open/diff'] = ok({ from, to: head, files: [{ path: 'guides/webhooks.md', status: 'A', add: page.length, del: 0, viewed: true }], diff, isCut: false })
  w.replies['POST /v1/proposals/*/approve'] = ok({ isOk: true, message: 'Pushed 1 commit to worktree-webhook-docs and opened https://github.com/acme/docs/pull/87' })
}
const toast = '[data-testid=toast]'
const seen = (t, css) => t.page.locator(css).waitFor()
const newSession = async t => { await t.button('New session', { exact: true }).click(); await seen(t, toast) }
const openTerminal = async t => { await t.button('Terminal', { exact: true }).click(); await t.settle(400) }
const stopRow = async (t, title) => {
  await t.page.locator('aside[aria-label=Agents] [data-agent]', { hasText: title }).first().hover()
  await t.page.getByRole('button', { name: new RegExp(`^Stop ${title}`) }).first().click()
  await seen(t, '[role=alertdialog]')
}
const restartAll = async t => {
  await t.button('Search or run').click()
  await t.page.keyboard.type('restart')
  await t.page.getByRole('option', { name: /Restart stopped agents/ }).click()
}
const sessions = go({ screen: 'session', agentId: 'a-parser' })
const update = (isInstalling = false) => w => { w.app.notices = { update: { version: '0.4.0', isInstalling }, warning: null } }
const skew = { kind: 'skew', app: '0.4.0', daemon: '0.3.0' }
const plugin = { kind: 'plugin', app: '0.3.0', plugin: '0.2.4' }
const opensNotes = async t => { await t.button('What’s new').click(); await seen(t, '[data-testid=release-notes]'); await t.settle(200) }
const notes040 = { version: '0.4.0', day: '2026-12-19', body: `### New

- **Pipelines as a wheel.** Every pipeline shows as one wheel, with Retry and Run on its row.
- **Counts on the folded sidebar.** Each icon shows how many items wait behind it.
- **Agents carry on.** They pick up where they were after sleep, lost internet, a crash or a restart.

### Changed

- A log watcher keeps one report per problem and updates it in place.
- Ended monitors leave **Monitors › Running**, unless an approval still waits. See [the guide](https://docs.acme.dev/monitors).

### Fixed

- \`dominus update\` no longer stops when the download folder is full.` }
const notes031 = { version: '0.3.1', day: '2026-12-18', body: `### Fixed

- The board no longer jumps to the top when an agent finishes.
- Long PR titles wrap in **Monitors › PRs** in place of running under the buttons.` }
const notes032 = { version: '0.3.2', day: '2026-12-18', body: '' }
const ghLogin = { cli: 'gh', host: 'github.com', state: 'out', account: '', source: null, envVar: '', missingScopes: [], err: '', at: min(3), argv: ['gh', 'auth', 'login', '--hostname', 'github.com'], command: 'gh auth login --hostname github.com', scopesArgv: [], install: 'https://github.com/cli/cli#installation', isEnterprise: false }
const loggedOut = w => { w.replies['GET /v1/logins'] = ok({ logins: [ghLogin] }) }
const logIn = async t => { await t.button('Log in', { exact: true }).first().click(); await t.settle(500) }
const github = go({ screen: 'settings', id: 'github' })
const manyCounts = w => {
  busy(w)
  w.snapshot.counts = { ...w.snapshot.counts, needs: 104, watching: 112, proposals: 120, notes: 101 }
  w.replies['GET /v1/todos'] = todoList(Array.from({ length: 132 }, (_, i) => ({ ...todos()[0], id: `t${i}` })))
}

const SCREENS = [['hub', 'Hub'], ['board', 'Board'], ['session', 'Sessions'], ['logs', 'Logs'], ['monitors', 'Monitors'], ['approvals', 'Approvals'], ['tickets', 'Tickets'], ['todo', 'Todo'], ['diagrams', 'Diagrams'], ['automations', 'Automations'], ['settings', 'Settings']]

export default {
  id: 'frame', name: 'App frame', prefix: 'Frame',
  hash: 'board',
  world: w => { busy(w); openable(w) },
  sections: [
    {
      id: 'window', title: 'The window', about: 'The title bar, the sidebar and the screen you are on. Every screen sits inside this frame.',
      code: ['main.tsx', 'screens/titlebar.tsx', 'screens/winbuttons.tsx', 'screens/nav.tsx'],
      boards: [
        { id: 'Window', title: 'Window with the sidebar open', when: 'Dominus is running and the sidebar is expanded.' },
        { id: 'Window-Folded', title: 'Window with the sidebar folded', when: 'Dominus opens with the sidebar folded to icons.', isShut: true },
        { id: 'Window-Settings', title: 'Settings picked at the bottom', when: 'You pick Settings, which sits apart from the other pages.', hash: go({ screen: 'settings' }) },
        { id: 'Window-Small', title: 'Smallest window', when: 'You shrink the window as far as it goes. The sidebar scrolls.', size: [960, 600] },
        { id: 'Window-Small-Folded', title: 'Smallest window, sidebar folded', when: 'You shrink the window and fold the sidebar.', size: [960, 600], isShut: true },
        { id: 'Titlebar', title: 'Title bar', when: 'The window is at its normal size.', clip: 'header.titlebar', pad: 0 },
        { id: 'Titlebar-Maximized', title: 'Title bar of a maximized window', when: 'The window fills the screen, so Maximize turns into Restore.', clip: 'header.titlebar', pad: 0, world: w => { w.win.isMaximized = true } },
        ...SCREENS.map(([screen, name]) => ({ id: `Titlebar-${name}`, title: `Title bar on ${name}`, when: `You are on ${name}.`, crop: [480, 0, 480, 32], hash: go({ screen }) })),
        { id: 'Titlebar-Hover', title: 'Pointer on Minimize', when: 'You point at any title bar button except Close.', crop: [1200, 0, 240, 40], hover: true, act: async t => { await t.button('Minimize').hover() } },
        { id: 'Titlebar-Close-Hover', title: 'Pointer on Close', when: 'You point at Close, which turns red.', crop: [1200, 0, 240, 40], hover: true, act: async t => { await t.button('Close', { exact: true }).hover() } },
      ],
    },
    {
      id: 'sidebar', title: 'Sidebar', about: 'Every page with a count of what waits there. Orange needs you, pink is watching, blue is a note and gray is a plain count.',
      code: ['screens/nav.tsx', 'screens/drafts.tsx', 'screens/logs/reports.ts'],
      boards: [
        { id: 'Sidebar', title: 'Every kind of count', when: 'Agents need you, monitors and log watchers run, and approvals, notes, drafts and todos wait.' },
        { id: 'Sidebar-Open', title: 'Sidebar, open', when: 'The same sidebar on its own.', clip: 'nav.nav', pad: 0 },
        { id: 'Sidebar-Logs-Need', title: 'A log watcher needs you', when: 'A log watcher reports a problem, so Logs shows it in place of how many watchers run.', clip: 'nav.nav', pad: 0, world: w => { w.replies['GET /v1/watchers'] = ok({ watchers: watchers(), reports: [report({})], limit: 10 }) } },
        { id: 'Sidebar-Folded-Logs-Need', title: 'A log watcher needs you, folded', when: 'A log watcher reports a problem and the sidebar is folded.', clip: 'nav.nav', pad: 0, isShut: true, world: w => { w.replies['GET /v1/watchers'] = ok({ watchers: watchers(), reports: [report({})], limit: 10 }) } },
        { id: 'Sidebar-Quiet', title: 'Nothing to count', when: 'No agent runs and nothing waits.', clip: 'nav.nav', pad: 0, world: w => { quiet(w); w.replies['GET /v1/todos'] = todoList([]); w.replies['GET /v1/watchers'] = ok({ watchers: [], reports: [], limit: 10 }); w.replies['GET /v1/tickets/drafts'] = ok({ drafts: [], unseen: 0 }) } },
        { id: 'Sidebar-Many', title: 'Counts over 99, open', when: 'More than 99 items wait. The open sidebar shows the whole number.', clip: 'nav.nav', pad: 0, world: manyCounts },
        { id: 'Sidebar-Folded', title: 'Sidebar, folded', when: 'The counts sit on the icons.', clip: 'nav.nav', pad: 0, isShut: true },
        { id: 'Sidebar-Folded-Quiet', title: 'Folded with nothing to count', when: 'No agent runs and nothing waits.', clip: 'nav.nav', pad: 0, isShut: true, world: w => { quiet(w); w.replies['GET /v1/todos'] = todoList([]); w.replies['GET /v1/watchers'] = ok({ watchers: [], reports: [], limit: 10 }); w.replies['GET /v1/tickets/drafts'] = ok({ drafts: [], unseen: 0 }) } },
        { id: 'Sidebar-Folded-Many', title: 'Counts over 99, folded', when: 'More than 99 items wait. The folded sidebar stops at 99+.', clip: 'nav.nav', pad: 0, isShut: true, world: manyCounts },
        { id: 'Sidebar-Hover', title: 'Pointer on a page', when: 'You point at a page you are not on.', clip: 'nav.nav', pad: 0, hover: true, act: async t => { await t.page.locator('nav [data-screen=monitors]').hover() } },
        { id: 'Sidebar-Focus', title: 'Page picked with the keyboard', when: 'You move through the sidebar with Tab.', clip: 'nav.nav', pad: 0, act: async t => { await t.page.locator('nav [data-screen=board]').focus(); await t.page.keyboard.press('Tab') } },
      ],
    },
    {
      id: 'new-session', title: 'New session', about: 'New session starts a blank Claude session in your default folder and opens it as soon as it is listed.',
      code: ['screens/nav.tsx', '../../../backend/daemon/agents.ts', '../../../backend/services/launch.ts'],
      hash: sessions,
      boards: [
        { id: 'Session-Starting', title: 'Starting', when: 'You clicked New session and Claude is starting.', replies: { 'POST /v1/sessions': PENDING }, act: async t => { await t.button('New session', { exact: true }).click() } },
        { id: 'Session-Starting-Open', title: 'The button while it starts', when: 'The button is off until Claude answers.', crop: 'nav .starts', pad: 12, replies: { 'POST /v1/sessions': PENDING }, act: async t => { await t.button('New session', { exact: true }).click() } },
        { id: 'Session-Starting-Folded', title: 'The folded button while it starts', when: 'The sidebar is folded, so the icon only dims.', crop: 'nav .starts', pad: 12, isShut: true, replies: { 'POST /v1/sessions': PENDING }, act: async t => { await t.button('New session', { exact: true }).click() } },
        { id: 'Session-Started', title: 'Started', when: 'Claude started. The session opens once Dominus lists it.', replies: { 'POST /v1/sessions': ok({ isOk: true, message: 'Started new-session in the background backgrounded · 7d2e91ab   claude attach 7d2e91ab    open in this t', name: 'new-session', jobId: '7d2e91ab' }) }, act: newSession },
        { id: 'Session-No-Folder', title: 'No default folder', when: 'The default folder in Settings was moved or deleted.', replies: { 'POST /v1/sessions': fail(422, `There’s no folder ~/projects.`, [{ field: 'folder', message: `There’s no folder ~/projects.` }]) }, act: newSession },
        { id: 'Session-No-Claude', title: 'Claude not found', when: 'The claude command is not installed or not on the path.', size: [1200, 900], crop: toast, pad: 16, replies: { 'POST /v1/sessions': ok({ isOk: false, message: `Couldn’t start claude: spawn claude ENOENT`, name: 'new-session' }) }, act: newSession },
        { id: 'Session-Claude-Failed', title: 'Claude refused to start', when: 'Claude ran and stopped with an error.', size: [1200, 900], crop: toast, pad: 16, replies: { 'POST /v1/sessions': ok({ isOk: false, message: 'claude --bg failed: Not logged in · Please run /login', name: 'new-session' }) }, act: newSession },
        { id: 'Session-Untrusted', title: 'Folder not trusted yet', when: 'Claude does not trust the default folder, so the start waits on the Board.', size: [1200, 900], crop: toast, pad: 16, replies: { 'POST /v1/sessions': ok({ isOk: false, message: `Claude doesn’t trust ~/projects yet. Trust it on the Board to start new-session`, name: 'new-session' }) }, act: newSession },
        { id: 'Session-Sandbox-Home', title: 'Folder too wide for the sandbox', when: 'Every agent runs in the sandbox and the default folder is your home folder.', size: [1200, 900], crop: toast, pad: 16, replies: { 'POST /v1/sessions': ok({ isOk: false, message: `A sandboxed agent can’t start in /home/dev: it holds your home folder, which the sandbox can’t keep it out of. Pick a project folder, or set Settings › General › Default folder to one.`, name: 'new-session' }) }, act: newSession },
        { id: 'Session-Sandbox-Dominus', title: 'Default folder holds Dominus', when: 'Every agent runs in the sandbox and the default folder is the Dominus checkout.', size: [1200, 900], crop: toast, pad: 16, replies: { 'POST /v1/sessions': ok({ isOk: false, message: `A sandboxed agent can’t start in /home/dev/projects/dominus: it holds Dominus itself, whose code runs outside the sandbox. Start it in a worktree of Dominus, or another folder.`, name: 'new-session' }) }, act: newSession },
        { id: 'Session-Sandbox-Packages', title: 'Sandbox packages missing', when: 'The sandbox is on and its packages are not installed.', size: [1200, 900], crop: toast, pad: 16, replies: { 'POST /v1/sessions': ok({ isOk: false, message: `A sandboxed agent can’t start: the sandbox needs bubblewrap and socat, which aren’t installed. Run ~/.local/share/dominus/current/install.sh in a terminal to install them (sudo), or turn off Run in the sandbox.`, name: 'new-session' }) }, act: newSession },
        { id: 'Session-Sandbox-Apparmor', title: 'Sandbox stopped by AppArmor', when: 'Ubuntu blocks the sandbox until it has its own profile.', size: [1200, 900], crop: toast, pad: 16, replies: { 'POST /v1/sessions': ok({ isOk: false, message: `A sandboxed agent can’t start: Ubuntu’s AppArmor would stop every command it runs. Run ~/.local/share/dominus/current/install.sh in a terminal once (sudo) to give the sandbox its own AppArmor profile, or turn on Settings › General › Allow local sockets.`, name: 'new-session' }) }, act: newSession },
        { id: 'Session-No-Dominusd', title: 'dominusd did not answer', when: 'dominusd stopped before it could answer.', size: [1200, 900], crop: toast, pad: 16, replies: { 'POST /v1/sessions': { status: 0, type: '', body: { title: 'socket hang up' } } }, act: newSession },
      ],
    },
    {
      id: 'connection', title: 'Connection and reading', about: 'Banners under the title bar say when what you see may be old or missing. Each one leaves by itself once the problem is gone.',
      code: ['main.tsx', 'api.ts', '../../../backend/services/snapshot.ts'],
      boards: [
        { id: 'Connecting', title: 'Connecting', when: 'Dominus just opened and dominusd has not answered yet.', replies: unanswered(PENDING) },
        { id: 'Connecting-Sidebar', title: 'Connecting, in the sidebar', when: 'The dot is red until dominusd answers.', crop: 'nav .brand', pad: 12, replies: unanswered(PENDING) },
        { id: 'Connecting-Folded', title: 'Connecting with the sidebar folded', when: 'The folded sidebar has no room for the dot.', isShut: true, replies: unanswered(PENDING) },
        { id: 'Unreachable', title: 'Can’t reach dominusd', when: 'Dominus opened and dominusd could not be started.', replies: unanswered({ status: 0, type: '', body: { title: 'socket hang up' } }), act: async t => { await t.connection(false) } },
        { id: 'Lost', title: 'Lost dominusd', when: 'dominusd stopped while the window was open. The last known state stays up.', act: async t => { await t.connection(false) } },
        { id: 'Stale', title: 'dominusd is behind', when: 'dominusd answers but has not looked at your agents for over ten seconds.', world: w => { w.snapshot.stale = 'dominusd last looked 34s ago' } },
        { id: 'Read-Failed', title: 'One read failed', when: 'One part of Dominus could not be read.', replies: { 'GET /v1/tickets/drafts': fail(500, 'Something went wrong') } },
        { id: 'Read-Failed-Many', title: 'Several reads failed', when: 'dominusd stopped answering part way, so every read fails.', replies: Object.fromEntries(['GET /v1/tickets/drafts', 'GET /v1/todos', 'GET /v1/watchers', 'GET /v1/settings'].map(k => [k, { status: 0, type: '', body: { title: 'dominusd gave no answer in 60 s' } }])) },
      ],
    },
    {
      id: 'versions', title: 'Versions that don’t match', about: 'Dominus has a window, a background service and a Claude Code plugin. These banners say when one of them is on another version.',
      code: ['main.tsx', '../main/updates.ts', '../main/notices.ts'],
      boards: [
        { id: 'Version-Skew', title: 'Window and dominusd differ', when: 'An update changed one of them and restarting dominusd did not help.', world: w => { w.app.notices = { update: null, warning: skew } } },
        { id: 'Version-Skew-Banner', title: 'The banner on its own', when: 'Restart Dominus restarts both.', clip: '[data-testid=skew]', pad: 0, world: w => { w.app.notices = { update: null, warning: skew } } },
        { id: 'Plugin-Skew', title: 'Claude Code has another plugin version', when: 'The Dominus plugin in Claude Code is older than the app.', world: w => { w.app.notices = { update: null, warning: plugin } } },
        { id: 'Plugin-Skew-Small', title: 'The plugin banner in a small window', when: 'The text wraps when the window is narrow.', size: [960, 600], world: w => { w.app.notices = { update: null, warning: plugin } } },
        { id: 'Banners-Stacked', title: 'Several banners at once', when: 'dominusd is behind, a read failed and the versions differ.', world: w => { w.snapshot.stale = 'dominusd last looked 34s ago'; w.app.notices = { update: null, warning: skew } }, replies: { 'GET /v1/tickets/drafts': fail(500, 'Something went wrong') } },
      ],
    },
    {
      id: 'toasts', title: 'Toasts', about: 'A short message after something you did. It leaves after five seconds, or stays as long as the pointer is on it.',
      code: ['main.tsx', 'toasts.ts', 'refs.ts'],
      hash: sessions,
      boards: [
        { id: 'Toast', title: 'It worked', when: 'You stopped an agent.', replies: { 'POST /v1/agents/*/close': ok({ isOk: true, message: 'Stopped API docs for webhooks; claude attach job-a-docs resumes it' }) }, act: async t => { await stopRow(t, 'API docs for webhooks'); await t.page.getByRole('alertdialog').getByRole('button', { name: 'Stop agent', exact: true }).click(); await seen(t, toast) } },
        { id: 'Toast-Error', title: 'It failed', when: 'Claude could not stop the agent.', replies: { 'POST /v1/agents/*/close': ok({ isOk: false, message: `Couldn’t close API docs for webhooks: no such job` }) }, act: async t => { await stopRow(t, 'API docs for webhooks'); await t.page.getByRole('alertdialog').getByRole('button', { name: 'Stop agent', exact: true }).click(); await seen(t, toast) } },
        { id: 'Toast-Link', title: 'With a link', when: 'You approved a pull request, and the message holds its address.', hash: go({ screen: 'approvals', id: 'p-open' }), world: withOpenPr, act: async t => { await t.button('Push and open', { exact: true }).click(); await seen(t, toast) } },
        { id: 'Toast-Plain-Part', title: 'A success toast', when: 'The message fits on one line.', crop: toast, pad: 16, replies: { 'POST /v1/agents/*/close': ok({ isOk: true, message: 'Stopped API docs for webhooks; claude attach job-a-docs resumes it' }) }, act: async t => { await stopRow(t, 'API docs for webhooks'); await t.page.getByRole('alertdialog').getByRole('button', { name: 'Stop agent', exact: true }).click(); await seen(t, toast) } },
        { id: 'Toast-Error-Part', title: 'An error toast', when: 'The border turns red.', crop: toast, pad: 16, replies: { 'POST /v1/agents/*/close': ok({ isOk: false, message: `Couldn’t close API docs for webhooks: no such job` }) }, act: async t => { await stopRow(t, 'API docs for webhooks'); await t.page.getByRole('alertdialog').getByRole('button', { name: 'Stop agent', exact: true }).click(); await seen(t, toast) } },
      ],
    },
    {
      id: 'confirm', title: 'Confirm question', about: 'Dominus asks before it does something you may not want. Escape, Cancel and a click outside all mean no.',
      code: ['ui.tsx', 'api.ts', 'screens/session.tsx', 'screens/palette.tsx'],
      hash: sessions,
      boards: [
        { id: 'Confirm', title: 'Plain question', when: 'You asked to restart every stopped agent.', hash: 'board', world: w => addStopped(w), act: async t => { await restartAll(t); await seen(t, '[role=alertdialog]') } },
        { id: 'Confirm-Danger', title: 'Question about stopping something', when: 'You stop an agent that is still working.', act: async t => { await stopRow(t, 'Streaming tokenizer') } },
        { id: 'Confirm-Skip', title: 'Question you can turn off', when: 'You stop an agent that is done, which you can choose not to be asked about.', act: async t => { await stopRow(t, 'API docs for webhooks') } },
        { id: 'Confirm-Skip-Checked', title: 'Don’t ask again ticked', when: 'You tick the box before you answer.', crop: '[role=alertdialog]', pad: 24, act: async t => { await stopRow(t, 'API docs for webhooks'); await t.page.getByRole('checkbox', { name: /ask again/ }).check() } },
        { id: 'Confirm-Focus', title: 'Cancel picked with the keyboard', when: 'You move from the main button to Cancel with Tab.', crop: '[role=alertdialog]', pad: 24, act: async t => { await stopRow(t, 'Streaming tokenizer'); await t.page.keyboard.press('Shift+Tab') } },
        { id: 'Confirm-Skip-Failed', title: 'The choice was not saved', when: 'You ticked Don’t ask again and the settings file could not be written.', replies: { 'PATCH /v1/settings': fail(500, 'Something went wrong'), 'POST /v1/agents/*/close': PENDING }, act: async t => { await stopRow(t, 'API docs for webhooks'); await t.page.getByRole('checkbox', { name: /ask again/ }).check(); await t.page.getByRole('alertdialog').getByRole('button', { name: 'Stop agent', exact: true }).click(); await seen(t, toast) } },
      ],
    },
    {
      id: 'update', title: 'Update notice', about: 'Dominus looks for a new release once a day and says so in the corner.',
      code: ['screens/updatenotice.tsx', '../main/updates.ts', '../main/notices.ts'],
      hash: sessions,
      boards: [
        { id: 'Update', title: 'An update is out', when: 'A newer release was found.', world: update() },
        { id: 'Update-Card', title: 'The notice on its own', when: 'Update installs it, Details opens the release notes and the cross hides it.', crop: '[data-testid=update]', pad: 16, world: update() },
        { id: 'Update-Installing', title: 'Installing', when: 'You pressed Update. The app restarts by itself when it is ready.', world: update(true) },
        { id: 'Update-Installing-Card', title: 'The notice while installing', when: 'It can’t be hidden until the install ends.', crop: '[data-testid=update]', pad: 16, world: update(true) },
        { id: 'Update-Failed', title: 'The update failed', when: 'The download or its check failed, so the old version keeps running.', world: w => { update()(w); w.app.update = 1 }, act: async t => { await t.button('Update', { exact: true }).click(); await seen(t, toast) } },
        { id: 'Update-Dismissed', title: 'Hidden', when: 'You closed it. The notice returns when you next open Dominus.', world: update(), act: async t => { await t.button('Dismiss').click(); await t.fire('notices', { update: null, warning: null }); await seen(t, toast) } },
      ],
    },
    {
      id: 'release-notes', title: 'Release notes', about: 'Details on the update notice shows what changed since the version you have.',
      code: ['screens/releasenotes.tsx', '../main/releasenotes.ts'],
      world: update(),
      boards: [
        { id: 'Notes', title: 'One new release', when: 'You are one release behind.', world: w => { w.app.releaseNotes = { have: '0.3.0', releases: [notes040] } }, act: opensNotes },
        { id: 'Notes-Many', title: 'Several new releases', when: 'You skipped a few releases. The newest comes first.', world: w => { w.app.releaseNotes = { have: '0.3.0', releases: [notes040, notes032, notes031] } }, act: opensNotes },
        { id: 'Notes-Many-End', title: 'Further down', when: 'You scroll to the older releases. One of them only has internal changes.', crop: '[data-testid=release-notes]', pad: 24, world: w => { w.app.releaseNotes = { have: '0.3.0', releases: [notes040, notes032, notes031] } }, act: async t => { await opensNotes(t); await t.page.locator('.relnotes').evaluate(e => { e.scrollTop = e.scrollHeight }) } },
        { id: 'Notes-Loading', title: 'Loading', when: 'The notes are still being downloaded.', world: w => { w.app.releaseNotes = PENDING }, act: opensNotes },
        { id: 'Notes-Failed', title: 'Not loaded', when: 'The notes could not be downloaded.', world: w => { w.app.releaseNotes = null }, act: opensNotes },
        { id: 'Notes-Installing', title: 'Open while installing', when: 'You pressed Update and opened What’s new.', world: w => { update(true)(w); w.app.releaseNotes = { have: '0.3.0', releases: [notes040] } }, act: opensNotes },
        { id: 'Notes-Update-Failed', title: 'The update failed from here', when: 'You pressed Update in the dialog and the install failed.', world: w => { w.app.releaseNotes = { have: '0.3.0', releases: [notes040] }; w.app.update = 1 }, act: async t => { await opensNotes(t); await t.page.locator('[role=dialog]').getByRole('button', { name: 'Update', exact: true }).click(); await seen(t, toast) } },
        { id: 'Notes-Link-Failed', title: 'GitHub did not open', when: 'You pressed View on GitHub and no browser could be opened.', world: w => { w.app.releaseNotes = { have: '0.3.0', releases: [notes040] }; w.open.url = 'Failed to open: No application is registered as handling this file' }, act: async t => { await opensNotes(t); await t.button('View on GitHub').click(); await seen(t, toast) } },
      ],
    },
    {
      id: 'terminal', title: 'Terminal panel', about: 'A shell that slides over any screen. Open it with the title bar button or Ctrl and the backquote key. Logging in to GitHub or GitLab runs here too.',
      code: ['screens/termpanel.tsx', 'screens/terminal.tsx', 'screens/logins.tsx', '../main/pty.ts'],
      boards: [
        { id: 'Terminal', title: 'Open', when: 'You opened the terminal. It stays running when you hide it.', act: openTerminal },
        { id: 'Terminal-Small', title: 'Open in a small window', when: 'The panel takes at most 60% of the window.', size: [960, 600], act: openTerminal },
        { id: 'Terminal-Login', title: 'Logging in to GitHub', when: 'You pressed Log in and gh waits for you.', hash: github, world: w => { loggedOut(w); w.pty = '\x1b[32m?\x1b[0m \x1b[1mWhat is your preferred protocol for Git operations on this host?\x1b[0m \x1b[36mHTTPS\x1b[0m\n\x1b[32m?\x1b[0m \x1b[1mHow would you like to authenticate GitHub CLI?\x1b[0m \x1b[36mLogin with a web browser\x1b[0m\n\n\x1b[33m!\x1b[0m First copy your one-time code: \x1b[1mAB12-CD34\x1b[0m\n\x1b[1mPress Enter\x1b[0m to open https://github.com/login/device in your browser... ' }, act: logIn },
        { id: 'Terminal-Login-Done', title: 'Logged in', when: 'gh ended. The panel keeps its last lines until you close it.', hash: github, replies: { 'POST /v1/logins/check': ok({ isOk: true, message: 'gh is logged in to github.com as dev.' }) }, world: w => { loggedOut(w); w.pty = '\x1b[32m✓\x1b[0m Authentication complete.\n- gh config set -h github.com git_protocol https\n\x1b[32m✓\x1b[0m Configured git protocol\n\x1b[32m✓\x1b[0m Logged in as \x1b[1mdev\x1b[0m\n'; w.ptyExit = 0 }, act: logIn },
        { id: 'Terminal-Login-Failed', title: 'The login failed', when: 'gh ended with an error.', hash: github, replies: { 'POST /v1/logins/check': ok({ isOk: false, message: `gh isn’t logged in to github.com.` }) }, world: w => { loggedOut(w); w.pty = 'failed to authenticate via web browser: This device code has expired.\n'; w.ptyExit = 1 }, act: logIn },
        { id: 'Terminal-Login-Missing', title: 'The command is missing', when: 'gh was removed after Dominus last checked it.', hash: github, replies: { 'POST /v1/logins/check': ok({ isOk: false, message: `gh isn’t installed.` }) }, world: w => { loggedOut(w); w.pty = 'gh: No such file or directory\n'; w.ptyExit = 127 }, act: logIn },
        { id: 'Terminal-No-Python', title: 'No terminal can start', when: 'Python 3 is missing, which every terminal in Dominus needs.', hash: github, replies: { 'POST /v1/logins/check': ok({ isOk: false, message: `gh isn’t logged in to github.com.` }) }, world: w => { loggedOut(w); w.pty = '\nspawn python3 ENOENT\n'; w.ptyExit = null }, act: logIn },
      ],
    },
  ],
}

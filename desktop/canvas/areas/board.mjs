import { ok, fail, PENDING, min, hour, day, HOME, go, agent, agents, ghPr, glPr } from '../world.mjs'
import { PR_MONITOR, busy, doneMore, failedLine, idleMore, logMonitor, otherMonitor, prMonitor, started, stopped, trustRepo, use, workingMore } from './board-data.mjs'

const lane = name => `section.lane[aria-label="${name}"]`
const CLEAN = [1442, 900]
const strip = 'section.strip'
const card = id => `[data-agent="${id}"]`
const hover = sel => async t => {
  await t.page.locator(sel).first().hover()
  await t.page.locator('.tip').waitFor()
}
const whole = async t => {
  await t.page.evaluate(() => {
    const el = document.querySelector('.tip')
    el.style.left = `${Math.round(parseFloat(el.style.left))}px`
    el.style.top = `${Math.round(parseFloat(el.style.top))}px`
  })
}
const list = async t => { await t.page.getByRole('radio', { name: 'List' }).click() }
const chip = name => async t => { await t.page.locator('header.head').getByRole('button', { name }).click() }
const filter = text => async t => { await t.page.getByRole('textbox', { name: 'Filter agents' }).fill(text) }
const then = (...acts) => async t => { for (const a of acts) await a(t) }
const only = (...made) => w => use(w, made)
const tip = made => ({ world: only(made), act: then(hover(card(made.id)), whole), hover: true, size: CLEAN, clip: '.tip' })

const TOAST = { crop: '.toast', pad: 16 }
const CUT_OFF = { status: 0, type: '', body: { title: 'dominusd closed the connection part way through its answer' } }
const askStop = async t => {
  await t.page.locator('[data-monitor="a-mon-231:b1"]').getByRole('button', { name: 'Stop monitor' }).click()
  await t.page.getByRole('alertdialog').waitFor()
}
const yesStop = async t => {
  await t.page.getByRole('alertdialog').getByRole('button', { name: 'Stop monitor' }).click()
  await t.page.getByTestId('toast').waitFor()
}
const stopReply = reply => ({ 'POST /v1/monitors/*/stop': reply })
const without = id => async t => {
  use(t.w, t.w.snapshot.agents.map(a => (a.id === id ? { ...a, monitors: [], monitor: false } : a)))
  await t.snapshot()
  await t.settle(100)
}

const trustWorld = (...repos) => w => {
  use(w, busy())
  w.snapshot.untrusted = repos
}
const trustOnly = (...repos) => w => {
  use(w, [agents()[0]])
  w.snapshot.untrusted = repos
}
const TRUST = 'POST /v1/untrusted/*/trust'
const DISMISS = 'POST /v1/untrusted/*/dismiss'
const pressTrust = async t => { await t.page.locator('.trust-card').getByRole('button', { name: /^Trust and start/ }).first().click() }
const pressDismiss = async t => { await t.button('Dismiss').first().click() }
const toast = async t => { await t.page.getByTestId('toast').waitFor() }
const noTrust = async t => {
  t.w.snapshot.untrusted = []
  await t.snapshot()
  await t.settle(100)
}
const many = trustRepo({
  id: '8ab31c0e77f4', folder: `${HOME}/infra`, brings: [{ what: '1 hook', file: '.claude/settings.json' }],
  starts: [{ title: 'Find out why the plan shows drift', isAuto: false, at: min(16) }, { title: 'monitor !64', isAuto: true, at: min(9) }, { title: 'Pin the provider versions', isAuto: false, at: min(4) }],
})

const LONG = 'Work out why the nightly reconciliation job writes the same invoice twice when the bank file arrives late'
const longOnes = () => [
  agent({ id: 'l-needs', title: LONG, repo: 'billing', branch: 'ENG-455-nightly-reconciliation-writes-twice', role: 'worker', state: 'needs', need: 'permission', cmd: 'Allow Bash(npm run reconcile -- --from 2026-12-01 --to 2026-12-18 --dry-run --report ./reports/reconcile-december.json ⏎+3)?', stateSince: min(4), since: min(70), tickets: ['ENG-455', 'ENG-460', 'ENG-471'], prs: [glPr('billing', 1311, 'a'), glPr('billing', 1312, 'b'), glPr('billing', 1318, 'c')] }),
  agent({ id: 'l-work', title: LONG, repo: 'billing', branch: 'worktree-late-bank-file', role: 'reviewer', state: 'working', cmd: 'Read(src/reconciliation/importers/bank-file/late-arrival-handler.ts)', stateSince: min(3), since: min(70), tickets: ['ENG-455'], prs: [glPr('billing', 1311, 'a'), glPr('billing', 1312, 'b')] }),
  agent({ id: 'l-done', title: LONG, repo: 'billing', branch: 'worktree-late-bank-file-2', role: 'tester', state: 'done', cmd: 'The late file was read twice because its name changes when the bank sends it again.', since: hour(3), toReview: 14, tickets: ['ENG-455'], prs: [glPr('billing', 1311, 'a')] }),
  agent({ id: 'l-idle', title: LONG, repo: 'billing', branch: 'worktree-late-bank-file-3', state: 'idle', cmd: '', since: day(3), tickets: ['ENG-455'] }),
]
const WORDS = ['Login rate limit', 'Invoice PDF fonts', 'Slow search index', 'Retry queue metrics', 'Empty cart banner', 'Session timeout copy', 'Tax table update', 'Broken avatar links', 'Export column order', 'Webhook signatures', 'Password reset mail', 'Build cache key']
const crowd = () => [
  ...agents().slice(0, 2),
  ...WORDS.map((title, i) => agent({ id: `c-w${i}`, title, repo: ['api', 'web', 'billing'][i % 3], branch: `worktree-c${i}`, role: i % 4 ? 'new' : 'worker', state: 'working', cmd: ['Edit(src/index.ts)', 'Bash(npm test)', 'Grep(rateLimit)', 'Thinking…'][i % 4], stateSince: min(i + 1), since: min(40 + i), ctx: 70_000 * (i + 1), tickets: i % 4 ? [] : [`ENG-${480 + i}`] })),
  ...doneMore(), agents()[4], agents()[5], ...WORDS.slice(0, 5).map((title, i) => agent({ id: `c-d${i}`, title: `${title} check`, repo: 'web', state: 'done', cmd: 'Checked, nothing to change.', since: day(2 + i) })),
  agents()[6], ...idleMore(), prMonitor(), logMonitor(), otherMonitor(),
  ...[['ship-12', 'PR #512 pipeline, rebase state, comments', 'web'], ['ship-13', 'PR !128 pipeline, rebase state, comments', 'billing'], ['ship-14', 'PR !64 pipeline, rebase state, comments', 'infra'], ['ship-15', 'PR #233 pipeline, rebase state, comments', 'api'], ['ship-16', 'PR #234 pipeline, rebase state, comments', 'api']].map(([id, description, repo], i) => prMonitor({ key: `${id}:b1`, description, startedAt: hour(i + 1), event: { line: '[push] head moved to 91ac0de', tag: 'push', at: min(12 + i * 9) } }, { id, title: `monitor ${description.split(' ')[1]}`, repo })),
]

const low = () => [agents()[0], ...WORDS.slice(0, 11).map((title, i) => agent({ id: `c-w${(i + 5) % 11}`, title, repo: 'web', branch: `worktree-c${i}`, state: 'working', cmd: 'Bash(npm test)', stateSince: min(i + 1), ctx: 60_000 * (i + 1), prompt: 'Find out why this is slow and fix it', last: { who: 'agent', text: 'The slow part is one query. I am adding an index for it.' } })), prMonitor()]

const monitorStates = () => [
  prMonitor({ state: 'action', event: { line: failedLine, tag: 'failed', at: min(3) } }),
  logMonitor(),
  otherMonitor(),
  prMonitor({ key: 'a-mon-128:b1', state: 'stale', description: 'PR !128 pipeline, rebase state, comments', startedAt: hour(6), event: { line: '[comment] @amy on src/totals.ts:41: "Round here, not in the loop" id=9921', tag: 'comment', at: hour(3) } }, { id: 'a-mon-128', title: 'monitor !128', repo: 'billing' }),
  prMonitor({ key: 'a-mon-512:b1', description: 'PR #512 pipeline, rebase state, comments', startedAt: min(1) }, { id: 'a-mon-512', title: 'monitor #512', repo: 'web' }),
]
const oneMonitor = over => w => use(w, [...agents().filter(a => a.id !== 'a-mon-231'), prMonitor(over)])

export default {
  id: 'board', name: 'Board', prefix: 'Board', hash: go({ screen: 'board' }),
  world: w => use(w, busy()),
  sections: [
    {
      id: 'lanes', title: 'Lanes', about: 'The Board sorts every agent into four lanes by what it is doing. It is the screen you open to see who needs you.',
      code: ['screens/board.tsx', 'screens/roles.tsx'],
      boards: [
        { id: 'Lanes', title: 'Lanes on a working day', when: 'Agents are running and you open Board in the sidebar.' },
        { id: 'Lanes-Crowded', title: 'More agents than fit', when: 'There are more agents and monitors than the window has room for, so each lane and the strip scroll.', world: w => use(w, crowd()) },
        { id: 'Needs-Kinds', title: 'Needs you: permission, question, input', when: 'An agent waits for a permission, for an answer, or for other input.', size: CLEAN, clip: lane('Needs you'), world: only(...agents().slice(0, 2), agent({ id: 'n-input', title: 'Upgrade the billing SDK', repo: 'billing', branch: 'worktree-billing-sdk', state: 'needs', need: 'input', cmd: 'Waiting: input needed', stateSince: min(22), since: min(22) }), agent({ id: 'n-mcp', title: 'Look up the outage ticket', repo: 'infra', state: 'needs', need: 'permission', cmd: 'Allow getJiraIssue (MCP)?', stateSince: min(1), since: min(1) })) },
        { id: 'Needs-Watchers', title: 'A monitor and a ticket writer that ask', when: 'A monitor or a ticket writer shows in a lane only while it needs you.', size: CLEAN, clip: lane('Needs you'), world: only(prMonitor({ state: 'action', event: { line: failedLine, tag: 'failed', at: min(3) } }, { state: 'needs', lane: 'needs', need: 'permission', cmd: 'Allow Bash(npm run lint -- --fix)?', since: min(3) }), agent({ id: 'n-writer', title: 'draft d7k2m9xq', repo: 'web', role: 'writer', draftWriter: true, state: 'needs', need: 'question', cmd: '? Should the export keep the old column order?', since: min(8) })) },
        { id: 'Roles', title: 'Role labels', when: 'Dominus started the agent for a job, so its card names the role. An agent started in a terminal has none.', size: CLEAN, clip: lane('Working'), world: only(...[['worker', 'ENG-412', 'Worker on a ticket'], ['reviewer', 'ENG-398', 'Reviewer of a merge request'], ['tester', 'ENG-377', 'Tester of a change'], ['todo', '', 'Todo handed to an agent'], ['new', '', 'Started from New agent'], [undefined, '', 'Started in a terminal']].map(([role, key, title], i) => agent({ id: `r-${i}`, title, repo: 'api', branch: `worktree-r${i}`, role, kind: role ? 'bg' : 'term', state: 'working', cmd: ['Edit(src/checkout.ts)', 'Bash(git diff origin/main)', 'browser_click (MCP)', 'Read(README.md)', 'Grep(session)', 'Thinking…'][i], stateSince: min(i + 1), ctx: 60_000 * (i + 1), tickets: key ? [key] : [] }))) },
        { id: 'Refs', title: 'Pull request and ticket links', when: 'The agent works on a pull request, a merge request, a ticket, or several of them.', size: CLEAN, clip: lane('Working'), world: only(agent({ id: 'f-1', title: 'Add a retry to checkouts', state: 'working', cmd: 'Bash(gh pr checks 231)', prs: [ghPr('api', 231, 'a')] }), agent({ id: 'f-2', title: 'Better invoice rounding', repo: 'billing', state: 'working', cmd: 'Bash(glab mr diff 128)', prs: [glPr('billing', 128, 'a')] }), agent({ id: 'f-3', title: 'Checkout copy', role: 'worker', state: 'working', cmd: 'Edit(src/retry.ts)', tickets: ['ENG-412'] }), agent({ id: 'f-4', title: 'Database cleanup', role: 'worker', state: 'working', cmd: 'Bash(git rebase origin/main)', prs: [ghPr('api', 231, 'a'), ghPr('api', 232, 'b'), glPr('billing', 128, 'c')], tickets: ['ENG-412', 'ENG-398'] })) },
        { id: 'Context', title: 'Context ring levels', when: 'The ring fills as the agent uses up its context window.', size: CLEAN, clip: lane('Working'), world: only(...[['Audit log export', 0], ['Billing copy fixes', 250_000], ['Currency rounding', 500_000], ['Deploy script cleanup', 800_000], ['Email templates', 950_000], ['Full text search', 1_000_000]].map(([title, ctx], i) => agent({ id: `x-${i}`, title, state: 'working', cmd: 'Thinking…', stateSince: min(i + 1), ctx }))) },
        { id: 'Working-Doing', title: 'What a working agent is doing', when: 'The blue line names the tool that runs now, or says it is thinking.', size: CLEAN, clip: lane('Working'), world: only(...[['Audit the login flow', 'Thinking…'], ['Break up the tokenizer', 'Edit(src/parse/tokenizer.ts)'], ['Clean up test data', 'Bash(set -e ⏎+4)'], ['Dig into the 502s', 'search_logs (MCP)'], ['Every caller of parse', 'Agent(Find every caller of parse)']].map(([title, cmd], i) => agent({ id: `d-${i}`, title, state: 'working', cmd, stateSince: min(i + 1), ctx: 90_000 }))) },
        { id: 'Done-Older', title: 'Done, with files to review and older ones', when: 'More than four agents are done, so the rest fold into short rows.', size: CLEAN, clip: lane('Done') },
        { id: 'Idle-Stopped', title: 'Idle and stopped agents', when: 'You have seen the agent’s result, or its process has stopped.', size: CLEAN, clip: lane('Idle'), world: only(agents()[6], agent({ id: 'i-new', title: 'New session', repo: 'web', role: 'new', state: 'idle', cmd: 'New session', since: min(7) }), agent({ id: 'i-pr', title: 'Login cookie path', state: 'idle', cmd: 'Fixed.', since: hour(2), prs: [ghPr('api', 229, 'a')] }), ...idleMore(), stopped({ id: 'i-stop', title: 'Nightly backup check', repo: 'infra', since: day(2) })) },
        { id: 'Long-Names', title: 'Long names and many links', when: 'Names, commands and links are longer than a lane is wide.', world: w => use(w, [...longOnes(), prMonitor({ description: 'PR !1311 pipeline, rebase state, comments, and the nightly reconciliation job that runs after it', event: { line: '[comment] @amy on src/reconciliation/importers/bank-file/late-arrival-handler.ts:118: "This reads the file a second time when the name changes, can we key on the content?" id=99213', tag: 'comment', at: min(5) } })]) },
        { id: 'Card-Focus', title: 'Card reached with the keyboard', when: 'You move through the cards with Tab. Enter opens the agent.', size: CLEAN, clip: lane('Needs you'), act: async t => { await t.page.keyboard.press('Tab'); await t.page.locator(card('a-export')).focus() } },
        { id: 'Empty', title: 'No agents yet', when: 'Nothing is running and nothing has finished.', world: w => use(w, []) },
        { id: 'Connecting', title: 'Connecting', when: 'The app has just opened and dominusd has not answered yet.', replies: { 'GET /v1/snapshot': PENDING } },
      ],
    },
    {
      id: 'hover', title: 'Hover card', about: 'Rest the mouse on an agent or a monitor to read what was asked, what it last said and how full its context is.',
      code: ['screens/board.tsx', 'app.css'],
      boards: [
        { id: 'Hover', title: 'Hover card on a working agent', when: 'The mouse rests on a card for a quarter of a second.', act: hover(card('a-parser')), hover: true },
        { id: 'Hover-Needs', title: 'Agent that needs you', when: 'The agent asked for a permission, and Claude wrote a recap of its work.', ...tip(agents()[0]) },
        { id: 'Hover-Review', title: 'Done, with files to review', when: 'The agent finished and changed files you have not looked at.', ...tip(agents()[4]) },
        { id: 'Hover-Review-One', title: 'Done, with one file to review', when: 'One changed file is left to look at and there is no recap.', ...tip(doneMore()[0]) },
        { id: 'Hover-You', title: 'Your message has no answer yet', when: 'You wrote last, so the card shows only your message.', ...tip(agents()[6]) },
        { id: 'Hover-New', title: 'New session with no task', when: 'A session is open and nobody has asked it anything yet.', ...tip(agent({ id: 'i-new', title: 'New session', repo: 'web', branch: 'main', state: 'idle', cmd: 'New session', since: min(7), ctx: 0 })) },
        { id: 'Hover-High', title: 'Context nearly full', when: 'The agent has used 80% or more of its context, so the number and the bar turn orange.', ...tip(agent({ ...agents()[2], ctx: 874_000 })) },
        { id: 'Hover-Long', title: 'Long messages are cut', when: 'The task is longer than two lines and the answer is longer than four.', ...tip(agent({ ...agents()[1], branch: 'ENG-455-nightly-reconciliation-writes-twice', prompt: 'The nightly reconciliation job writes the same invoice twice when the bank file arrives late. Find out why, write a test that shows it, then fix it without changing the file format.', last: { who: 'agent', text: 'The importer keys each file on its name, and the bank sends a late file again under a new name. The second copy passes the check for files already read, so every row in it is written again. I can key on a hash of the content instead, or store the bank’s own batch number. The hash needs no change on their side, but the batch number also catches files they edit. Which one…' }, recap: undefined })) },
        { id: 'Hover-Stopped', title: 'Stopped agent', when: 'The agent’s process is gone, so there is no model or message to show.', ...tip(idleMore()[0]) },
        { id: 'Hover-Working-You', title: 'Working on your first message', when: 'The agent is working and has not answered yet, so only your message shows.', ...tip(workingMore()[0]) },
        { id: 'Hover-Above', title: 'Hover card above a low card', when: 'There is no room under the card, so the hover card opens above it.', world: w => use(w, low()), act: hover(card('c-w0')), hover: true },
        { id: 'Hover-Older', title: 'Hover card on an older agent', when: 'The mouse rests on one of the short rows at the end of Done.', act: hover(card('a-readme')), hover: true },
        { id: 'Hover-Monitor', title: 'Hover card on a monitor', when: 'The mouse rests on a row of the Monitors strip.', act: hover('[data-monitor="a-mon-logs:b4"]'), hover: true },
        { id: 'Hover-Monitor-Quiet', title: 'Monitor with no event yet', when: 'The monitor has not reported anything since it started.', world: oneMonitor({}), act: then(hover('[data-monitor="a-mon-231:b1"]'), whole), hover: true, size: CLEAN, clip: '.tip' },
        { id: 'Hover-Monitor-Stale', title: 'Stale monitor', when: 'The monitor’s process is gone, so its kind turns gray.', world: w => use(w, monitorStates()), act: then(hover('[data-monitor="a-mon-128:b1"]'), whole), hover: true, size: CLEAN, clip: '.tip' },
        { id: 'Hover-Monitor-Action', title: 'Monitor that needs you', when: 'A job failed, so the monitor’s kind turns orange.', world: w => use(w, monitorStates()), act: then(hover('[data-monitor="a-mon-231:b1"]'), whole), hover: true, size: CLEAN, clip: '.tip' },
      ],
    },
    {
      id: 'list', title: 'List', about: 'The same agents in one table, lane by lane. Switch with Lanes and List at the top right.',
      code: ['screens/board.tsx'],
      boards: [
        { id: 'List', title: 'List view', when: 'You pick List at the top right.', act: list },
        { id: 'List-Focus', title: 'Row reached with the keyboard', when: 'You move through the rows with Tab. Enter or Space opens the agent.', size: [1440, 1300], clip: 'table.grid', act: async t => { await list(t); await t.page.keyboard.press('Tab'); await t.page.locator(`tr${card('a-parser')}`).focus() } },
        { id: 'List-Hover', title: 'Row under the mouse', when: 'The mouse is over a row. The list has no hover card.', size: [1440, 1300], clip: 'table.grid', hover: true, act: async t => { await list(t); await t.page.locator(`tr${card('a-login')}`).hover() } },
        { id: 'List-Long', title: 'Long names in the list', when: 'A name is so long that it pushes the other columns.', world: w => use(w, [...longOnes(), ...agents()]), act: list },
        { id: 'List-Empty', title: 'List with no agents', when: 'You pick List and nothing is running.', world: w => use(w, []), act: list },
      ],
    },
    {
      id: 'find', title: 'Filter and lane counts', about: 'Type to narrow the agents by name, repo, branch, prompt or folder. Click a count at the top to hide or show its lane.',
      code: ['screens/board.tsx', 'ui.tsx'],
      boards: [
        { id: 'Filter', title: 'Filter with matches', when: 'You type a repo, a branch or a few words of the prompt.', act: filter('billing') },
        { id: 'Filter-None', title: 'Filter with no match', when: 'No agent has the text you typed.', act: filter('kafka') },
        { id: 'Filter-Trust', title: 'Filter that finds a waiting repo', when: 'The text matches a repo that waits for trust, or the name of a start that waits there.', world: w => { use(w, busy()); w.snapshot.untrusted = [trustRepo(), many] }, act: filter('docs') },
        { id: 'Filter-List', title: 'List filtered', when: 'You type in the filter while List is picked.', act: then(list, filter('billing')) },
        { id: 'Filter-List-None', title: 'List with no match', when: 'No agent in the list has the text you typed.', act: then(list, filter('kafka')) },
        { id: 'Lane-Hidden', title: 'One lane hidden', when: 'You click the idle count, so its lane goes away and the count fades.', act: chip(/idle/) },
        { id: 'Lanes-One', title: 'Only Needs you shown', when: 'You click the other three counts to hide their lanes.', act: then(chip(/working/), chip(/done/), chip(/idle/)) },
        { id: 'Lanes-All-Hidden', title: 'Every lane hidden', when: 'You click all four counts.', act: then(chip(/need you/), chip(/working/), chip(/done/), chip(/idle/)) },
        { id: 'List-Hidden', title: 'List without idle and done agents', when: 'You hide lanes while List is picked.', act: then(list, chip(/done/), chip(/idle/)) },
        { id: 'List-All-Hidden', title: 'List with every lane hidden', when: 'You click all four counts while List is picked.', act: then(list, chip(/need you/), chip(/working/), chip(/done/), chip(/idle/)) },
      ],
    },
    {
      id: 'monitors', title: 'Monitors strip', about: 'What watches your pull requests, logs and long commands, under the lanes. Stop ends one monitor and leaves its agent running.',
      code: ['screens/board.tsx', 'api.ts'],
      boards: [
        { id: 'Strip-States', title: 'Monitors in every state', when: 'Monitors need action, watch, or have gone stale because their process is gone.', world: w => use(w, [...agents().slice(0, 7), ...monitorStates()]) },
        { id: 'Strip-Action', title: 'Needs action', when: 'The last event is one you must act on, such as a failed job.', clip: strip, world: w => use(w, [monitorStates()[0]]) },
        { id: 'Strip-Watching', title: 'Watching: logs, a script and a pull request', when: 'The monitors run. The label says what each one follows.', clip: strip, world: w => use(w, [logMonitor(), otherMonitor(), prMonitor()]) },
        { id: 'Strip-Stale', title: 'Stale', when: 'The monitor’s process is gone but its agent never heard that it ended.', clip: strip, world: w => use(w, [monitorStates()[3]]) },
        { id: 'Strip-Empty', title: 'No monitors', when: 'Nothing is being watched.', clip: strip, world: w => use(w, agents().slice(0, 7)) },
        { id: 'Stop-Ask', title: 'Stop asks first', when: 'You click Stop on a monitor.', act: askStop },
        { id: 'Stop-Ask-Remember', title: 'Don’t ask again ticked', when: 'You tick the box, so the next Stop will not ask.', crop: '[role=alertdialog]', pad: 24, act: async t => { await askStop(t); await t.page.getByRole('checkbox', { name: 'Don\'t ask again' }).check() } },
        { id: 'Stopped', title: 'Stopped: toast', when: 'You confirm and the monitor ends. Its agent keeps running.', replies: stopReply(ok({ isOk: true, message: `Stopped ${PR_MONITOR}; monitor #231 keeps running` })), act: then(askStop, yesStop, without('a-mon-231')) },
        { id: 'Stop-No-Process', title: 'No process found: toast', when: 'The monitor’s process had already gone when you confirmed.', ...TOAST, replies: stopReply(ok({ isOk: false, message: `Couldn't find the process for ${PR_MONITOR}; it may have just ended` })), act: then(askStop, yesStop) },
        { id: 'Stop-Ended', title: 'Already ended: toast', when: 'The monitor ended while the question was open.', ...TOAST, replies: stopReply(ok({ isOk: false, tone: 'info', message: `${PR_MONITOR} has already ended` })), act: then(askStop, yesStop) },
        { id: 'Stop-Gone', title: 'Monitor gone: toast', when: 'The monitor’s agent closed while the question was open.', ...TOAST, replies: stopReply(fail(404, 'That monitor isn\'t running any more.')), act: then(askStop, yesStop) },
        { id: 'Stop-Failed', title: 'Couldn’t stop it: toast', when: 'Linux refused to end the monitor’s process.', ...TOAST, replies: stopReply(ok({ isOk: false, message: `Couldn't stop ${PR_MONITOR}: EPERM` })), act: then(askStop, yesStop) },
        { id: 'Stop-Cut-Off', title: 'dominusd stopped: toast', when: 'dominusd stopped just as you confirmed.', ...TOAST, replies: stopReply(CUT_OFF), act: then(askStop, yesStop) },
        { id: 'Stop-Remember-Failed', title: 'Don’t ask again not saved: toast', when: 'You ticked the box and confirmed, but the setting could not be written.', ...TOAST, replies: { ...stopReply(PENDING), 'PATCH /v1/settings': fail(500, 'Something went wrong') }, act: async t => { await askStop(t); await t.page.getByRole('checkbox', { name: 'Don\'t ask again' }).check(); await yesStop(t) } },
      ],
    },
    {
      id: 'trust', title: 'Trust a repo', about: 'Claude will not start in a folder it does not trust. The start waits here until you trust the repo or dismiss it.',
      code: ['screens/trust.tsx', 'screens/board.tsx'],
      boards: [
        { id: 'Trust', title: 'A start waits for trust', when: 'An agent was started in a repo Claude has not seen before.', world: trustWorld(trustRepo()) },
        { id: 'Trust-Plain', title: 'Repo that sets nothing up', when: 'The repo has no hooks, servers or other Claude settings.', clip: '.trust-card', world: trustOnly(trustRepo({ brings: [] })) },
        { id: 'Trust-Everything', title: 'Repo that sets up a lot', when: 'The repo brings hooks, helpers, variables, allowed actions and MCP servers.', clip: '.trust-card', world: trustOnly(trustRepo({ brings: [{ what: '3 hooks', file: '.claude/settings.json' }, { what: '1 helper command', file: '.claude/settings.json' }, { what: '4 environment variables', file: '.claude/settings.json' }, { what: '12 allowed actions', file: '.claude/settings.local.json' }, { what: '2 MCP servers', file: '.mcp.json' }] })) },
        { id: 'Trust-Auto', title: 'Automatic start', when: 'Dominus started the agent by itself, such as a monitor for a new pull request.', clip: '.trust-card', world: trustOnly(trustRepo({ starts: [{ title: 'monitor #87', isAuto: true, at: min(25) }] })) },
        { id: 'Trust-Many', title: 'Several starts in one repo', when: 'More agents were started in the same repo while it waited.', clip: '.trust-card', world: trustOnly(many) },
        { id: 'Trust-Two-Repos', title: 'Two repos wait', when: 'Starts wait in more than one repo. The count at the top adds them up.', size: CLEAN, clip: lane('Needs you'), world: trustOnly(trustRepo({ brings: [] }), many) },
        { id: 'Trusting', title: 'Trusting', when: 'You clicked Trust and start, and the agent is starting.', world: trustWorld(trustRepo()), replies: { [TRUST]: PENDING }, act: pressTrust },
        { id: 'Trusted', title: 'Trusted and started: toast', when: 'The repo is trusted and its agent started.', world: trustWorld(trustRepo()), replies: { [TRUST]: ok({ isOk: true, message: started('write-the-webhook-docs', '3f9a1c2e') }) }, act: then(pressTrust, toast, noTrust) },
        { id: 'Trusted-Many', title: 'Several started: toast', when: 'The repo is trusted and everything that waited started.', ...TOAST, world: trustWorld(many), replies: { [TRUST]: ok({ isOk: true, message: 'Started 3 agents in ~/projects/infra' }) }, act: then(pressTrust, toast, noTrust) },
        { id: 'Trust-Dismissed', title: 'Dismissed', when: 'You clicked Dismiss. The card goes away, the start is dropped and no message shows.', world: trustWorld(trustRepo()), replies: { [DISMISS]: { status: 204, type: '', body: '' } }, act: then(pressDismiss, noTrust) },
        { id: 'Trust-Refused', title: 'Trust not saved: toast', when: 'Claude’s own settings file could not be changed, so the card stays.', world: trustWorld(trustRepo()), replies: { [TRUST]: ok({ isOk: false, message: `Couldn't trust ${HOME}/docs: /home/dev/.claude.json isn't in a form Dominus knows` }) }, act: then(pressTrust, toast) },
        { id: 'Trust-Start-Failed', title: 'Trusted, but not started: toast', when: 'The repo is trusted now, but Claude did not start.', ...TOAST, world: trustWorld(trustRepo()), replies: { [TRUST]: ok({ isOk: false, message: 'Couldn\'t start claude: spawn claude ENOENT' }) }, act: then(pressTrust, toast, noTrust) },
        { id: 'Trust-Some-Failed', title: 'Some starts failed: toast', when: 'Several starts waited and two of them did not start.', ...TOAST, world: trustWorld(many), replies: { [TRUST]: ok({ isOk: false, message: 'Couldn\'t start claude: claude --bg gave no answer in 60s; Couldn\'t start claude: claude --bg gave no answer in 60s' }) }, act: then(pressTrust, toast, noTrust) },
        { id: 'Trust-Cut-Off', title: 'dominusd stopped: toast', when: 'dominusd stopped just as you clicked Trust and start.', ...TOAST, world: trustWorld(trustRepo()), replies: { [TRUST]: CUT_OFF }, act: then(pressTrust, toast) },
        { id: 'Trust-Dismissing', title: 'Dismissing', when: 'You clicked Dismiss and dominusd has not answered yet.', size: CLEAN, clip: '.trust-card', world: trustOnly(trustRepo()), replies: { [DISMISS]: PENDING }, act: pressDismiss },
        { id: 'Trust-Gone', title: 'Nothing waits any more: toast', when: 'The starts were trusted or dismissed somewhere else first.', ...TOAST, world: trustWorld(trustRepo()), replies: { [TRUST]: ok({ isOk: false, message: 'Nothing is waiting for that repo any more' }) }, act: then(pressTrust, toast, noTrust) },
        { id: 'Trust-List', title: 'Waiting repos above the list', when: 'You pick List while starts wait for trust.', world: trustWorld(trustRepo(), many), act: list },
      ],
    },
    {
      id: 'narrow', title: 'Narrow windows', about: 'The Board in a small window and in a window of its own.',
      code: ['app.css', 'screens/board.tsx'],
      boards: [
        { id: 'Narrow', title: 'Two by two', when: 'The page is under 900 pixels wide and the window is at least 700 high.', size: [960, 900] },
        { id: 'Narrow-Shut', title: 'Sidebar folded', when: 'The window is at its narrowest and the sidebar is folded.', size: [960, 900], isShut: true },
        { id: 'Narrow-Low', title: 'Smallest window', when: 'The window is at its smallest, so it is too low for two rows of lanes.', size: [960, 600] },
        { id: 'Narrow-List', title: 'List in a narrow window', when: 'You pick List in the narrowest window.', size: [960, 900], act: list },
        { id: 'Narrow-Trust-List', title: 'Waiting repos in a narrow list', when: 'Starts wait for trust while List is picked in the narrowest window.', size: [960, 900], world: trustWorld(trustRepo(), many), act: list },
        { id: 'Own-Window', title: 'Board in its own window', when: 'You open Board in its own window.', size: [900, 640], hash: 'pop/page/board' },
        { id: 'Own-Window-Narrow', title: 'Own window at its narrowest', when: 'You make that window as narrow as it goes.', size: [420, 900], hash: 'pop/page/board' },
        { id: 'Own-Window-Narrow-List', title: 'List in the narrowest own window', when: 'You pick List in that window.', size: [420, 900], hash: 'pop/page/board', act: list },
      ],
    },
  ],
}

import { ok, fail, PENDING, min, hour, go, agent, monitorRow} from '../world.mjs'
import { attachFailed, add, drop, edit, family, member, pasts, recount, run, runs, stopped, snap, terminals, tickets, ghPr, glPr } from './sessions-data.mjs'
const at = (agentId, tab) => go({ screen: 'session', ...(agentId ? { agentId } : {}), ...(tab ? { tab } : {}) })
const open = async (t, group) => { await t.page.locator(`[data-group=${group}] .side-group-head`).click(); await t.settle(100) }
const blur = t => t.page.evaluate(() => document.activeElement?.blur())
const side = '[aria-label=Agents]', panel = '[aria-label=Inspector]'
const toast = t => t.page.getByTestId('toast').waitFor()
const answer = async (t, name) => { await t.page.getByRole('alertdialog').getByRole('button', { name, exact: true }).click() }
const prRow = (w, pr, o) => { const list = w.replies['GET /v1/prs'].body.prs; const was = list.findIndex(p => p.url === pr.url); const row = { ...list[0], ...pr, monitorKey: null, reviewAgent: null, ...o }; if (was >= 0) list[was] = { ...list[was], ...o }; else list.push(row) }
const reviews = o => ({ approvedBy: [], required: 1, changes: false, waiting: true, threads: 0, reviewers: ['amy'], ...o })
const PR231 = ghPr('api', 231, 'Retry failed checkouts with backoff'), PR229 = ghPr('api', 229, 'Set the session cookie path'), MR128 = glPr('billing', 128, 'Round invoices once, at the end')
const busyTree = w => {
  add(w, agent({ id: 'a-rev-231', title: 'Review ENG-412', repo: 'api', branch: 'ENG-412-retry-checkouts', role: 'reviewer', state: 'working', cmd: 'Bash(git diff origin/main)', prompt: '/dominus:review https://github.com/acme/api/pull/231', since: min(6), stateSince: min(1), tickets: [], prs: [PR231] }))
  w.snapshot.families = [family(PR231, { ticket: 'ENG-412', agents: [member('a-checkout', 'Retry failed checkouts', 'worker', 'author'), member('a-rev-231', 'Review ENG-412', 'reviewer', 'reviewer'), member('a-mon-231', 'monitor #231', 'monitor', 'watcher')] }),
    family(PR229, { agents: [member('a-login', 'Login cookie path', 'new', 'author')] }), family(MR128, { ticket: 'ENG-398', agents: [member('a-review', 'Review ENG-398', 'reviewer', 'reviewer')] })]
}
const tab = o => agent({ id: 'a-tab', title: 'Tidy the seed data', repo: 'api', state: 'done', kind: 'tab', where: 'tab 2', jobId: null, pane: { pane: '%7', session: 'ghostty-1', win: 1, window: '@7', tab: 2 }, cmd: 'The seed data has one account per plan.', since: min(21), stateSince: min(21), ctx: 33_000, ...o })
const nightly = o => stopped({ id: 'a-nightly', title: 'Nightly checks', repo: 'web', branch: 'worktree-nightly-checks', since: hour(5), stateSince: hour(5), prompt: 'Run the nightly checks', ...o })
const faded = t => t.page.waitForFunction(() => [...document.querySelectorAll('.xterm .scrollbar')].every(b => !b.classList.contains('visible') && Number(getComputedStyle(b).opacity) === 0))
const drawn = async t => {
  await t.page.evaluate(() => { const make = URL.createObjectURL; URL.createObjectURL = b => { void b.text().then(x => { window.__svg = x }); return make.call(URL, b) } })
  await t.page.getByRole('tab', { name: /Diagrams/ }).click()
  await t.page.getByTestId('diagram-image').waitFor()
  const svg = await (await t.page.waitForFunction(() => window.__svg)).jsonValue()
  await t.page.route('**/drawn.svg', r => r.fulfill({ body: svg, contentType: 'image/svg+xml' }))
  await t.page.getByTestId('diagram-image').evaluate(async i => { i.src = '/drawn.svg'; await i.decode() })
  await blur(t)
}
const diagram = `sequenceDiagram
  participant B as Browser
  participant A as api
  participant S as Sessions
  B->>A: POST /admin/login
  A->>S: create(user)
  S-->>A: session id
  A-->>B: Set-Cookie: Path=/
  B->>A: GET /admin
  A->>S: find(session id)
  A-->>B: 200`

const says = (id, title, when, { act, ...o }) => ({ id: `Toast-${id}`, title, when, crop: '[data-testid=toast]', pad: 10, ...o, act: async t => { await act(t); await snap(t) } })
const told = (isOk, message) => ok({ isOk, message })
const stopIt = async t => { await t.button('Stop agent').click(); await answer(t, 'Stop agent'); await toast(t) }
const closeIt = async t => { await t.button('Close tab', { exact: true }).first().click(); await answer(t, 'Close tab'); await toast(t) }
const restartIt = async t => { await t.button('Restart', { exact: true }).click(); await toast(t) }
const stopWatch = async t => { await t.page.locator(`${panel} .tree-member .icon-btn`).click(); await answer(t, 'Stop monitor'); await toast(t) }
const showIt = async t => { await t.button('Show in terminal').click(); await toast(t) }
const CLOSE = 'POST /v1/agents/*/close', RESTART = 'POST /v1/agents/*/restart', STOP_MONITOR = 'POST /v1/monitors/*/stop', GO = 'POST /v1/agents/*/go'
const withCrashed = w => { add(w, stopped({ id: 'a-crashed', title: 'Import the old orders', repo: 'api', branch: 'worktree-import-old-orders', failed: true, since: min(14), stateSince: min(14), prompt: 'Import the old orders' })) }
const crashedRow = t => t.page.locator('.x-row:has([data-agent=a-crashed])')
const withNightly = w => { add(w, nightly()) }
const inOther = w => { w.win.list = [{ id: 1, address: null }, { id: 2, address: { kind: 'page', page: 'hub' } }]; w.win.holders = [{ agentId: 'a-parser', win: 2, isShown: true }] }
const WATCH = 'PR #231 pipeline, rebase state, comments'

export default {
  id: 'sessions', name: 'Sessions', prefix: 'Sess',
  hash: at('a-parser'),
  world: w => {
    terminals(w); tickets(w)
    w.replies['GET /v1/monitors'] = ok({ monitors: runs() })
    const all = pasts()
    w.replies['GET /v1/history'] = ({ query }) => { const ids = query.get('ids')?.split(','); const q = query.get('q') ?? ''; const found = all.filter(p => (ids ? ids.includes(p.id) : `${p.title} ${p.repo} ${p.worktree} ${p.branch} ${p.ticket}`.toLowerCase().includes(q))); return ok({ agents: found, total: found.length, helpers: ids ? 0 : q ? 0 : 3 }) }
    busyTree(w)
  },
  sections: [
    {
      id: 'list', title: 'The list of agents', about: 'Sessions lists your agents by what they need from you. Monitors and closed agents are folded at the bottom.',
      code: ['screens/session.tsx', 'sidegroup.tsx', 'screens/monitorgroup.tsx', 'fold.ts'],
      boards: [
        { id: 'List', title: 'An agent open in its terminal', when: 'You open Sessions and pick an agent that is working.' },
        { id: 'Monitors', title: 'Monitors unfolded', when: 'You unfold Monitors. The group folds again when the app restarts.', crop: side, hover: true,
          world: w => {
            add(w, agent({ id: 'a-mon-128', title: 'monitor !128', repo: 'billing', role: 'monitor', isWatcher: true, watcher: true, monitor: true, state: 'done', lane: null, cmd: 'Two notes to answer.', monitors: [monitorRow({ key: 'a-mon-128:b1', description: 'MR !128 pipeline, rebase state, comments' })] }))
            w.replies['GET /v1/monitors'] = ok({ monitors: [...runs(), run('a-mon-128:b1', { group: 'needs', state: 'action', title: 'monitor !128', target: 'billing !128', forge: 'gl', url: MR128.url, startedAt: hour(2), lastEvent: { line: '[comment] amy asked for a test', tag: 'comment', at: min(4) }, waits: ['1001-reply', '1002-push'] }), run('a-logs:b1', { kind: 'logs', title: 'api staging errors', target: 'api staging', forge: null, startedAt: hour(3), state: 'stale', lastEvent: { line: '[error] 502 from checkout', tag: 'error', at: min(38) } }), run('a-pipe:b1', { kind: 'pipe', title: 'web main pipeline', target: 'web main', startedAt: min(52), lastEvent: { line: '[stage] deploy is running', tag: 'stage', at: min(2) } }), run('a-parser:b2', { kind: 'other', title: 'benchmark', target: '', forge: null, group: 'ended', state: 'ended', startedAt: hour(1), ended: { reason: 'exited with code 0', at: min(3) } })] })
            for (const g of ['needs', 'working', 'done', 'idle']) w.storage.local[`dominus.sessions.group.${g}`] = 'shut'
          },
          act: async t => { await open(t, 'monitors'); await t.page.locator('[data-monitor="a-mon-128:b1"]').hover() } },
        { id: 'Folded', title: 'Groups folded', when: 'You click the name of a group. It stays folded the next time.', clip: side, world: w => { for (const g of ['needs', 'done']) w.storage.local[`dominus.sessions.group.${g}`] = 'shut' } },
        { id: 'Limited', title: 'Long groups cut short', when: 'Settings limits each group to two rows. The agent you have open stays in the list.', clip: side, hash: at('a-login'), world: w => {
          w.setting('hub.limitGroups', true); w.setting('hub.groupMax', 2)
          add(w, agent({ id: 'a-tax', title: 'Tax on refunds', repo: 'billing', state: 'done', cmd: 'Refunds show their tax now.', since: hour(2) }), agent({ id: 'a-seats', title: 'Seats per team', repo: 'web', state: 'done', cmd: 'The team page counts seats.', since: hour(4) }))
          const list = w.snapshot.agents; list.push(list.splice(list.findIndex(a => a.id === 'a-login'), 1)[0])
        } },
        { id: 'Limited-Open', title: 'A cut group opened', when: 'You click Show more. Show fewer cuts it again.', clip: '[data-group=done]', hash: at('a-login'), world: w => { w.setting('hub.limitGroups', true); w.setting('hub.groupMax', 2); add(w, agent({ id: 'a-tax', title: 'Tax on refunds', repo: 'billing', state: 'done', cmd: 'Refunds show their tax now.', since: hour(2) })) }, act: async t => { await t.page.getByRole('button', { name: 'Show 1 more' }).last().click(); await blur(t) } },
        { id: 'Row-Hover', title: 'Stop button on a row', when: 'You point at a row. The stop button takes the place of the time.', hover: true, crop: '[data-group=done]', pad: 8, act: t => t.page.locator('[data-agent=a-docs]').hover() },
        { id: 'Search', title: 'Search with matches', when: 'You type part of a title, repo, branch or prompt.', clip: side, act: async t => { await t.page.getByLabel('Filter agents').fill('eng-'); await t.settle(700) } },
        { id: 'Searching', title: 'Closed agents still being searched', when: 'The search of closed agents has not come back.', clip: side, world: w => { const was = w.replies['GET /v1/history']; w.replies['GET /v1/history'] = o => (o.query.get('q') ? PENDING : was(o)) }, act: async t => { await t.page.getByLabel('Filter agents').fill('kafka'); await t.page.getByText('Reading the past agents…').waitFor() } },
        { id: 'Search-None', title: 'Search with no match', when: 'No agent, monitor or closed agent matches.', clip: side, act: async t => { await t.page.getByLabel('Filter agents').fill('kafka'); await t.settle(700) } },
        { id: 'Long', title: 'Long names, roles and many refs', when: 'A title or a command is longer than the row, or an agent has several PRs.', clip: side, world: w => {
          edit(w, 'a-checkout', { title: 'Retry failed checkouts when the payment provider times out or answers with a 5xx' })
          edit(w, 'a-export', { role: 'todo' }); edit(w, 'a-docs', { role: 'writer' })
          edit(w, 'a-login', { role: undefined, prs: [PR229, ghPr('web', 1184, 'x'), glPr('billing', 130, 'y')], tickets: ['ENG-377', 'ENG-398'] })
          edit(w, 'a-infra', { role: 'tester', cmd: '> Wait until the freeze ends.' })
        } },
        { id: 'Empty', title: 'No agents yet', when: 'No agent runs and none was closed.', hash: at(), world: w => { w.snapshot.agents.length = 0; w.snapshot.families = []; recount(w); w.replies['GET /v1/monitors'] = ok({ monitors: [] }); w.replies['GET /v1/history'] = ok({ agents: [], total: 0, helpers: 0 }) } },
        { id: 'Gone', title: 'The agent is gone', when: 'You follow a link to an agent that is neither running nor in the list of closed agents.', hash: at('a-old') },
        { id: 'Looking', title: 'Looking for the agent', when: 'You follow a link to an agent that is not running, and the closed agents have not been read yet.', hash: at('a-old'), replies: { 'GET /v1/history': PENDING } },
      ],
    },
    {
      id: 'kinds', title: 'Other kinds of sessions', about: 'The header follows the agent: its state, its role, and how it can be stopped.',
      code: ['screens/session.tsx', 'screens/board.tsx', 'screens/roles.tsx'],
      boards: [
        { id: 'Needs', title: 'Agent that needs you', when: 'It asks for a permission in its terminal.', hash: at('a-checkout') },
        { id: 'Stopped', title: 'Stopped agent', when: 'Its process ended, for example when the computer restarted. Restart brings it back.', hash: at('a-nightly'), world: w => { add(w, nightly()) } },
        { id: 'Monitor', title: 'Monitor’s own session', when: 'You open the agent behind a monitor. It joins the list while you look at it.', hash: at('a-mon-231') },
        { id: 'Outside', title: 'Agent that runs somewhere else', when: 'It runs in a terminal that Dominus did not open, so it can’t be shown or stopped here.', hash: at('a-own'), world: w => add(w, agent({ id: 'a-own', title: 'Try the new SDK', repo: 'web', state: 'idle', kind: 'term', where: 'terminal', jobId: null, cmd: 'The sample app builds.', since: min(33) })), replies: { 'GET /v1/agents/a-own/terminal': fail(409, "Try the new SDK runs outside the layout, so there’s nowhere to take you") } },
      ],
    },
    {
      id: 'stop', title: 'Stop, close and restart', about: 'Stopping keeps the conversation. Once an agent is gone, the next one in the list opens.',
      code: ['screens/session.tsx', 'ui.tsx', 'lastsession.ts'],
      boards: [
        { id: 'Stop-Ask', title: 'Stop question', when: 'You stop an agent that is not working.', hash: at('a-login'), act: t => t.button('Stop agent').click() },
        { id: 'Stop-Ask-Busy', title: 'Stop question for an agent at work', when: 'The agent is working and runs a monitor. This question can’t be turned off.', crop: '[role=alertdialog]', pad: 16, world: w => edit(w, 'a-parser', { monitors: [monitorRow({ key: 'a-parser:b2', kind: 'other', description: 'benchmark' })] }), act: t => t.button('Stop agent').click() },
        { id: 'Close-Ask', title: 'Close tab question', when: 'The agent runs in a terminal tab. The button says Close tab.', hash: at('a-tab'), world: w => add(w, tab()), act: t => t.button('Close tab', { exact: true }).first().click() },
        { id: 'Stop-Ask-Tab', title: 'Stop question for an agent in a tab', when: 'A background agent is open in a terminal tab. Both close, so this question can’t be turned off.', crop: '[role=alertdialog]', pad: 16, hash: at('a-tab'), world: w => add(w, tab({ jobId: 'job-a-tab' })), act: t => t.button('Stop agent').click() },
        { id: 'Stop-Done', title: 'Stopped, and the next one opens', when: 'You confirm. The message has the command that brings it back.', hash: at('a-login'), world: w => { w.replies['POST /v1/agents/*/close'] = ok({ isOk: true, message: 'Stopped Login cookie path; claude attach job-a-login resumes it' }) }, act: async t => { await t.button('Stop agent').click(); await answer(t, 'Stop agent'); await toast(t); drop(t.w, 'a-login'); await t.snapshot(); await t.settle(300); await blur(t) } },
        { id: 'Stop-Failed', title: 'Stop failed', when: 'Claude could not stop it.', hash: at('a-login'), world: w => { w.replies['POST /v1/agents/*/close'] = ok({ isOk: false, message: "Couldn’t close Login cookie path: No job found with id job-a-login" }) }, act: async t => { await t.button('Stop agent').click(); await answer(t, 'Stop agent'); await toast(t); await blur(t) } },
        { id: 'Restarted', title: 'Restarted', when: 'You click Restart on a stopped agent.', hash: at('a-nightly'), world: w => { add(w, nightly()); w.replies['POST /v1/agents/*/restart'] = ok({ isOk: true, message: 'Restarted Nightly checks' }) }, act: async t => { await t.button('Restart', { exact: true }).click(); await toast(t); edit(t.w, 'a-nightly', { isStopped: false, where: 'Background', cmd: 'New session', model: 'claude-opus-5-5' }); await t.snapshot(); await t.settle(300); await blur(t) } },
        { id: 'Restart-Failed', title: 'Restart refused', when: 'Claude does not trust the repo. Other failures show their reason the same way.', hash: at('a-nightly'), world: w => { add(w, nightly()); w.replies['POST /v1/agents/*/restart'] = ok({ isOk: false, message: "Claude doesn’t trust ~/projects/web yet. Trust it on the Board to start Nightly checks" }) }, act: async t => { await t.button('Restart', { exact: true }).click(); await toast(t); await blur(t) } },
        says('Tab-Closed', 'Tab closed', 'You close the tab of an agent.', { hash: at('a-tab'), world: w => add(w, tab()), replies: { [CLOSE]: told(true, 'Closed  (Tidy the seed data)') }, act: closeIt }),
        says('Tab-Stopped', 'Tab closed and agent stopped', 'You stop a background agent that is open in a tab.', { hash: at('a-tab'), world: w => add(w, tab({ jobId: 'job-a-tab' })), replies: { [CLOSE]: told(true, 'Closed  and stopped Tidy the seed data; claude attach job-a-tab resumes it') }, act: stopIt }),
        says('Removed', 'Failed agent removed', 'You click the cross of an agent that had failed.', { hash: at('a-nightly'), world: withNightly, replies: { [CLOSE]: told(true, 'Removed Nightly checks; claude --resume still lists its conversation') }, act: async t => { await t.button('Stop Nightly checks').click(); await answer(t, 'Stop agent'); await toast(t) } }),
        says('Closes-Differently', 'It would close another way now', 'The agent was opened in a tab after you saw the question.', { hash: at('a-login'), replies: { [CLOSE]: fail(409, 'That agent would now close another way: look again, then close it.') }, act: stopIt }),
        says('Cannot-Close', 'It can’t be closed', 'The agent changed while it was being closed.', { hash: at('a-login'), replies: { [CLOSE]: fail(409, "That agent can’t be closed.") }, act: stopIt }),
        says('Not-Running', 'The agent already ended', 'It ended before your click reached it.', { hash: at('a-login'), replies: { [CLOSE]: fail(404, "That agent isn’t running any more.") }, act: stopIt }),
        says('Ask-Not-Saved', 'Don’t ask again wasn’t saved', 'You ticked it, but the settings file can’t be written.', { hash: at('a-login'), replies: { [CLOSE]: PENDING, 'PATCH /v1/settings': fail(500, 'EACCES: permission denied') }, act: async t => { await t.button('Stop agent').click(); await t.page.getByRole('alertdialog').getByRole('checkbox').check(); await answer(t, 'Stop agent'); await toast(t) } }),
        says('Restart-Broke', 'Restart failed', 'Claude could not start it again.', { hash: at('a-nightly'), world: withNightly, replies: { [RESTART]: told(false, "Couldn’t restart Nightly checks: No job found with id job-a-nightly") }, act: restartIt }),
        says('Not-Stopped', 'It isn’t stopped', 'Something else restarted it first.', { hash: at('a-nightly'), world: withNightly, replies: { [RESTART]: fail(409, "Nightly checks isn’t stopped; r restarts only stopped background agents") }, act: restartIt }),
        { id: 'Failed', title: 'An agent that failed', when: 'Its job died in the middle of a turn. There is nothing left to stop, so its row offers to remove it.', hash: at('a-crashed'), hover: true, world: withCrashed, act: t => crashedRow(t).hover() },
        { id: 'Remove-Ask', title: 'Remove question', when: 'You remove an agent that failed.', hash: at('a-crashed'), world: withCrashed, act: async t => { await crashedRow(t).hover(); await t.button('Remove Import the old orders').click() } },
      ],
    },
    {
      id: 'terminal', title: 'Terminal, shell and diagrams', about: 'Terminal is the agent itself. Shell is your own prompt in its folder. Diagrams holds what it drew.',
      code: ['screens/session.tsx', 'screens/terminal.tsx', 'screens/popout.tsx', 'screens/diagrams.tsx'],
      boards: [
        { id: 'Shell', title: 'Shell tab', when: 'You click Shell.', hash: at('a-parser', 'shell') },
        { id: 'Shell-Outside', title: 'No shell for an agent that runs elsewhere', when: 'Dominus did not start the agent, so it can’t open a shell for it.', clip: '[aria-label=Session]', hash: at('a-own', 'shell'), world: w => add(w, agent({ id: 'a-own', title: 'Try the new SDK', repo: 'web', state: 'idle', kind: 'term', where: 'terminal', jobId: null, cmd: 'The sample app builds.', since: min(33) })), replies: { 'GET /v1/agents/a-own/shell': fail(409, "Try the new SDK runs outside the layout, so there’s nowhere to take you") } },
        { id: 'Starting', title: 'Terminal starting', when: 'The terminal has not drawn anything yet. The Shell tab looks the same.', clip: '[aria-label=Session]', replies: { 'GET /v1/agents/*/terminal': PENDING } },
        { id: 'Ended', title: 'Terminal ended', when: 'Claude could not attach to the agent, and you pressed a key. A clean exit says only that it ended.', clip: '[aria-label=Session]', world: w => { w.pty = attachFailed; w.ptyExit = 1 } },
        { id: 'Ended-Clean', title: 'Terminal ended cleanly', when: 'The program in it finished by itself.', clip: '[aria-label=Session]', world: w => { w.ptyExit = 0; w.pty = 'Detached from job-a-parser.\n' } },
        { id: 'Terminal-Gone', title: 'Terminal of an agent that just ended', when: 'The agent ended before the list caught up.', clip: '[aria-label=Session]', replies: { 'GET /v1/agents/*/terminal': fail(404, "That agent isn’t running any more.") } },
        { id: 'Elsewhere', title: 'Terminal open in another window', when: 'You opened this agent in its own window. Only one window can hold a terminal.', world: w => { w.win.list = [{ id: 1, address: null }, { id: 2, address: { kind: 'agent', id: 'a-parser', tab: 'terminal' } }]; w.win.holders = [{ agentId: 'a-parser', win: 2, isShown: true }] } },
        { id: 'Elsewhere-Page', title: 'Terminal open in the Hub window', when: 'A page in its own window holds the terminal. You can take it back here.', clip: '[data-testid=elsewhere]', world: inOther },
        { id: 'Shell-Left', title: 'Shell of an agent that ended', when: 'The agent ends while its shell is open. The shell stays until you leave it.', hash: at('a-parser', 'shell'), act: async t => { drop(t.w, 'a-parser'); await t.snapshot(); await t.settle(300) } },
        { id: 'Diagrams', title: 'Diagrams tab', when: 'The agent drew two diagrams. The newest one shows first.', hash: at('a-login'), world: w => { w.replies['GET /v1/agents/*/diagrams'] = ok({ diagrams: [{ id: 'cookie', title: 'Cookie paths', kind: 'mermaid', width: 600, height: 300 }, { id: 'login', title: 'Login after the fix', kind: 'mermaid', width: 700, height: 500, path: '/home/dev/login.png' }] }); w.replies['GET /v1/agents/*/diagrams/*/source'] = ok({ kind: 'mermaid', source: diagram }) }, act: drawn },
      ],
    },
    {
      id: 'details', title: 'Details on the right', about: 'The ticket, its pull requests and every agent on them, then the facts of this session.',
      code: ['screens/family.tsx', 'screens/family-model.ts', 'screens/session.tsx'],
      boards: [
        { id: 'Details', title: 'Ticket, PR and its agents', when: 'The agent works a ticket with an open PR.', hash: at('a-rev-231') },
        { id: 'Facts', title: 'No ticket and no PR', when: 'The agent runs in the repo itself and has nothing linked.', clip: panel, hash: at('a-infra') },
        { id: 'No-Jira', title: 'Ticket without a link', when: 'No Jira site is set, so the ticket can’t be opened. The checks have not started.', clip: panel, hash: at('a-rev-231'), world: w => { const j = w.replies['GET /v1/jira']; w.replies['GET /v1/jira'] = { ...j, body: { ...j.body, site: '' } }; prRow(w, PR231, { pipeline: { state: 'pending', job: '', done: 0, total: 12 } }) } },
        { id: 'Checks', title: 'PRs with different checks', when: 'One ticket has five open PRs. An agent on more than one of them sits under the ticket.', clip: panel, world: w => {
          const p = [ghPr('api', 240, 'a'), ghPr('web', 241, 'b'), glPr('billing', 140, 'c'), glPr('infra', 52, 'd'), ghPr('docs', 88, 'e')]
          edit(w, 'a-parser', { tickets: ['ENG-377'], prs: p, role: 'worker' })
          w.snapshot.families = p.map((x, i) => family(x, { ticket: 'ENG-377', agents: [member('a-parser', 'Streaming tokenizer', 'worker', 'author'), ...(i === 1 ? [member('p-rev', 'Review', null, 'reviewer', false)] : [])] }))
          prRow(w, p[0], { pipeline: { state: 'passed', job: '', done: 12, total: 12 }, reviews: reviews({ approvedBy: ['amy', 'sam'], required: 2 }), branch: { state: 'ok', behind: 0 } })
          prRow(w, p[1], { pipeline: { state: 'failed', job: 'e2e', done: 4, total: 9 }, reviews: reviews({ changes: true }), branch: { state: 'conflict', behind: null } })
          prRow(w, p[2], { pipeline: { state: 'manual', job: 'deploy staging', done: 8, total: 9 }, reviews: reviews({ approvedBy: ['sam'], required: 0 }), branch: { state: 'behind', behind: 3 } })
          prRow(w, p[3], { pipeline: { state: 'canceled', job: '', done: 1, total: 6 }, reviews: reviews({ required: 0 }), branch: { state: 'unknown', behind: null } })
          prRow(w, p[4], { pipeline: { state: 'none', job: '', done: 0, total: 0 }, reviews: reviews(), branch: { state: 'ok', behind: 0 } })
        } },
        { id: 'Merged', title: 'Merged, closed and unread PRs', when: 'A PR is no longer open, or Dominus has not read it.', clip: panel, world: w => {
          const p = [ghPr('api', 219, 'a'), ghPr('api', 222, 'b'), ghPr('web', 301, 'c')]
          edit(w, 'a-parser', { prs: [p[2]] })
          w.snapshot.families = [family(p[0], { state: 'merged', agents: [member('a-parser', 'Streaming tokenizer', 'new', 'author')] }), family(p[1], { state: 'closed', agents: [member('p-old', 'First try', null, 'author', false), member('a-parser', 'Streaming tokenizer', 'new', 'author')] })]
        } },
        { id: 'Agents', title: 'Agents in every state', when: 'Several agents work the same PR. Click one to open it.', clip: panel, hash: at('a-login'), world: w => {
          const w2 = (id, state) => agent({ id, title: id, repo: 'api', role: 'monitor', state: 'done', lane: null, isWatcher: true, watcher: true, monitors: [monitorRow({ key: `${id}:b1`, state, description: 'PR #229 pipeline' })] })
          add(w, agent({ id: 'x-needs', title: 'x-needs', state: 'needs', need: 'question', role: 'tester', cmd: 'Which browser?' }), agent({ id: 'x-work', title: 'x-work', state: 'working', role: 'reviewer', cmd: 'Read(a.ts)' }), agent({ id: 'x-idle', title: 'x-idle', state: 'idle', role: 'writer', since: hour(3) }), stopped({ id: 'x-stop', title: 'x-stop', role: 'todo' }), w2('x-watch', 'watching'), w2('x-action', 'action'), w2('x-stale', 'stale'), agent({ id: 'x-wait', title: 'x-wait', state: 'done', role: 'reviewer', cmd: 'Two comments to post.' }))
          w.snapshot.proposals = [1, 2].map(n => ({ id: `${n}-c`, kind: 'comment', status: 'pending', at: min(n), title: 'Comment', headline: null, preview: '', agentId: 'x-wait', isRunning: false, isEditable: true, isOnApprovals: true, canAlways: true, result: null, work: { repo: 'api', forge: 'gh', mr: null, ticket: '', branch: '', base: '', worktree: '', agent: '' } }))
          recount(w)
          const m = (id, role, part, live) => member(id, id, role, part, live)
          w.snapshot.families = [family(PR229, { agents: [m('p-gone', null, 'author', false), m('a-login', 'new', 'author'), m('x-needs', 'tester', 'author'), m('x-work', 'reviewer', 'reviewer'), m('x-wait', 'reviewer', 'reviewer'), m('x-idle', 'writer', 'author'), m('x-stop', 'todo', 'author'), m('x-watch', 'monitor', 'watcher'), m('x-action', 'monitor', 'watcher'), m('x-stale', 'monitor', 'watcher')] })]
        } },
        { id: 'Own-Monitors', title: 'Monitors the agent runs itself', when: 'The agent started monitors that are not about a PR.', clip: panel, world: w => edit(w, 'a-parser', { ctx: 846_000, monitors: [monitorRow({ key: 'a-parser:b2', kind: 'other', description: 'benchmark on every save' }), monitorRow({ key: 'a-parser:b3', kind: 'log-watcher', state: 'action', description: 'web dev server errors' }), monitorRow({ key: 'a-parser:b4', kind: 'other', state: 'stale', description: 'type check' })] }) },
        { id: 'Monitor-Ask', title: 'Stop monitor question', when: 'You click the stop button next to a monitor, here or in the list.', hash: at('a-rev-231'), act: t => t.page.locator(`${panel} .tree-member .icon-btn`).click() },
        { id: 'Monitor-Stopped', title: 'Monitor stopped', when: 'You confirm. The agent behind it keeps running.', hash: at('a-rev-231'), world: w => { w.replies['POST /v1/monitors/*/stop'] = ok({ isOk: true, message: 'Stopped PR #231 pipeline, rebase state, comments; monitor #231 keeps running' }) }, act: async t => { await t.page.locator(`${panel} .tree-member .icon-btn`).click(); await answer(t, 'Stop monitor'); await toast(t); await blur(t) } },
        { id: 'Show-Failed', title: 'Terminal app didn’t open', when: 'You click Terminal and the app set in Settings can’t start. Editor and Folder say why in the same place.', world: w => { w.replies['POST /v1/agents/*/go'] = ok({ isOk: false, message: "Couldn’t open Ghostty for Streaming tokenizer: spawn ghostty ENOENT" }) }, act: async t => { await t.button('Show in terminal').click(); await toast(t); await blur(t) } },
        says('Monitor-No-Process', 'Monitor already gone', 'You stop a monitor whose program can’t be found.', { hash: at('a-rev-231'), replies: { [STOP_MONITOR]: told(false, `Couldn’t find the process for ${WATCH}; it may have just ended`) }, act: stopWatch }),
        says('Monitor-Failed', 'Monitor not stopped', 'The computer refused to stop its program.', { hash: at('a-rev-231'), replies: { [STOP_MONITOR]: told(false, `Couldn’t stop ${WATCH}: EPERM`) }, act: stopWatch }),
        says('Monitor-Ended', 'Monitor had ended', 'It ended while the question was open.', { hash: at('a-rev-231'), replies: { [STOP_MONITOR]: told(false, `${WATCH} has already ended`) }, act: stopWatch }),
        says('Shown', 'Shown in a new terminal window', 'You click Terminal.', { replies: { [GO]: told(true, 'Streaming tokenizer, in a new Ghostty window') }, act: showIt }),
        says('Shown-Tab', 'Shown in its tab', 'The agent already has a tab in Ghostty.', { hash: at('a-tab'), world: w => add(w, tab()), replies: { [GO]: told(true, 'Tidy the seed data, in its tab') }, act: showIt }),
        says('Tab-Not-Shown', 'Its tab couldn’t be shown', 'The tab was closed in Ghostty a moment ago.', { hash: at('a-tab'), world: w => add(w, tab()), replies: { [GO]: told(false, "Couldn’t show Tidy the seed data's tab: can't find window: @7") }, act: showIt }),
        says('No-Terminal', 'No terminal app', 'The terminal app picked in Settings is not installed.', { replies: { [GO]: told(false, "Couldn’t open Ghostty for Streaming tokenizer: Ghostty isn’t on PATH: install it, or pick another terminal in Settings › Terminal") }, act: showIt }),
        says('No-Editor', 'No editor', 'You click Editor, and the editor picked in Settings is not installed.', { world: w => { w.open.editor = "VS Code isn’t on PATH (code): install it, or pick another editor in Settings › Editor" }, act: async t => { await t.button('Open in editor').click(); await toast(t) } }),
        says('No-Folder', 'Folder is gone', 'You click Editor, and the agent’s folder was deleted.', { world: w => { w.open.editor = "/home/dev/projects/web/.claude/worktrees/streaming-tokenizer isn’t there any more, so there is nothing to open." }, act: async t => { await t.button('Open in editor').click(); await toast(t) } }),
      ],
    },
    {
      id: 'narrow', title: 'Small windows', about: 'Below 1150 pixels of room, the details move behind a button.',
      code: ['app.css', 'screens/session.tsx'],
      boards: [
        { id: 'Narrow', title: 'Smallest window', when: 'The window is at its smallest size. The refs move into the header.', size: [960, 600], isShut: true, hash: at('a-checkout'), act: faded },
        { id: 'Narrow-Details', title: 'Details open in a small window', when: 'You click Details. Escape or the cross closes it.', size: [960, 600], isShut: true, hash: at('a-checkout'), act: async t => { await t.button('Details', { exact: true }).click(); await blur(t); await faded(t) } },
      ],
    },
  ],
}

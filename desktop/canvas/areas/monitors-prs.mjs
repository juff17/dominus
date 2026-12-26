import { ok, fail, PENDING, min, hour, day, go, ghPr, glPr, hosts } from '../world.mjs'
import { world as shared, T, watcher, mon, ev, runOf, recount, pipe, onPr } from './monitors-data.mjs'

const gl = glPr
const R = o => ({ approvedBy: [], required: 0, changes: false, waiting: false, threads: 0, reviewers: [], ...o })
const of = (state, tally) => ({ state, job: tally?.job ?? '', done: 0, total: 0, ...(tally ? { tally: T(tally) } : {}) })
const pr = (base, o) => ({ ...base, draft: false, author: 'dev', head: 'branch', base: 'main', createdAt: day(1), pipeline: of('none'), reviews: R(), branch: { state: 'ok', behind: 0 }, mine: true, review: false, asked: false, monitorKey: null, clone: null, autoStartWaits: null, reviewAgent: null, ...o })
const ask = (base, o) => pr(base, { mine: false, review: true, asked: true, author: 'amy', ...o })

function world(w) {
  shared(w)
  const add = (id, title, state, tag, text) => {
    const m = mon(id, { kind: 'pr-babysit', description: title, state, history: [runOf('b1', hour(3), [ev(tag, text, min(21))])] })
    w.snapshot.agents.push(watcher({ id, title, repo: 'web', cmd: text, monitors: [m] }))
    return m.key
  }
  const stale = add('a-mon-318', 'Watch acme/web #318', 'stale', 'pipeline', 'passed for b90c7714 in 9m, 0 of 8 checks failed')
  const action = add('a-mon-42', 'Watch platform/infra !42', 'action', 'manual', 'apply:staging (stage apply) is waiting for someone to run it')
  recount(w)
  const one = w.prs[0]
  w.prs = [
    one,
    pr(ghPr('api', 229, 'Set the session cookie path'), { head: 'login-cookie-path', pipeline: of('failed', { passed: 4, failed: 1, job: 'lint' }), reviews: R({ approvedBy: ['sam'], reviewers: ['sam'] }), branch: { state: 'behind', behind: null } }),
    pr(gl('billing', 131, 'Send one reminder for an overdue invoice, not one for every open line on it'), { head: 'ENG-420-one-reminder', pipeline: of('failed', { passed: 6, failed: 2, waiting: 2, job: 'test:unit' }), reviews: R({ approvedBy: ['amy'], required: 2, waiting: true, threads: 3, reviewers: ['amy', 'sam'] }), branch: { state: 'behind', behind: 3 } }),
    pr(gl('infra', 42, 'Move staging to the new node pool'), { head: 'staging-node-pool', pipeline: of('manual', { passed: 3, manual: 1, job: 'apply:staging' }), reviews: R({ approvedBy: ['amy', 'sam'], required: 2, reviewers: ['amy', 'sam'] }), monitorKey: action }),
    pr(ghPr('web', 318, 'Stream the CSV export'), { head: 'csv-export-stream', pipeline: of('passed', { passed: 8 }), reviews: R({ waiting: true, threads: 2, reviewers: ['amy'] }), branch: { state: 'conflict', behind: null }, monitorKey: stale }),
    pr(ghPr('web', 322, 'Show progress while an export runs'), { head: 'export-progress-bar', createdAt: min(4), pipeline: of('pending', { waiting: 5, job: 'build' }), reviews: R({ waiting: true }) }),
    pr(gl('ledger', 12, 'Post refunds to the ledger'), { head: 'ENG-431-refunds', createdAt: min(50), pipeline: of('passed', { passed: 5 }), reviews: R({ required: 1, waiting: true }), autoStartWaits: 'no clone of platform/ledger on this machine' }),
    pr(ghPr('docs', 77, 'Document the webhook events'), { head: 'webhook-docs', draft: true, pipeline: of('canceled', { passed: 1, canceled: 2, job: 'link check' }) }),
    pr(ghPr('docs', 80, 'Fix two typos'), { head: 'typos', createdAt: min(1), branch: { state: 'unknown', behind: null } }),
    { ...w.prs[2], pipeline: of('manual', { passed: 9, manual: 1, job: 'e2e:browsers' }), reviews: R({ required: 2, waiting: true, threads: 1, reviewers: ['dev', 'sam'] }), reviewAgent: { state: 'started', note: 'Review agent started; its comments wait in Approvals' } },
    ask(ghPr('web', 320, 'Keep filters in the address bar'), { author: 'sam', pipeline: of('running', { passed: 4, running: 2, job: 'build' }), reviews: R({ waiting: true, reviewers: ['dev'] }), reviewAgent: { state: 'started', note: 'Review agent started; its comments wait in Approvals · Tester started; its report will be in its session' } }),
    ask(gl('ledger', 15, 'Close a month only once'), { pipeline: of('passed', { passed: 5 }), reviews: R({ required: 1, waiting: true, reviewers: ['dev'] }), reviewAgent: { state: 'no-clone', note: 'No review agent: no clone of platform/ledger on this machine' } }),
    ask(ghPr('api', 226, 'Log the request id on every line'), { author: 'sam', pipeline: of('failed', { passed: 3, failed: 1, job: 'types' }), reviews: R({ changes: true, threads: 4, reviewers: ['dev', 'amy'] }), branch: { state: 'conflict', behind: null }, reviewAgent: { state: 'failed', note: "Review agent didn’t start: fatal: couldn't find remote ref refs/pull/226/head" } }),
  ]
  w.pipes.push(pipe('acme/api', 9120, { number: 790, ref: 'request-id', sha: '6bb0c2d17f', ...onPr(false, 'acme/api', 226), state: 'failed', tally: T({ passed: 3, failed: 1, job: 'types' }), broken: [{ id: '4390', name: 'types', stage: '', isProduction: false, scheduled: null }], at: hour(7), from: ['review'] }))
  const apply = w.pipes[6]
  w.pipes.push({ ...apply, key: 'gl:gitlab.acme.dev:platform/infra:70377', project: 'platform/infra', id: 70377, number: 70377, url: 'https://gitlab.acme.dev/platform/infra/-/pipelines/70377', sha: 'aa64c01e', pr: 'https://gitlab.acme.dev/platform/infra/-/merge_requests/42', prRef: '!42', from: ['mine'], tally: T({ passed: 3, manual: 1, job: 'apply:staging' }), gates: [{ ...apply.gates[0], key: 'gl:gitlab.acme.dev:platform/infra:70377:job:70380', id: '70380', name: 'apply:staging', stage: 'apply' }] })
}
const row = (t, part) => t.page.locator(`tr[data-pr$="${part}"]`)
const mark = async (t, ...parts) => { for (const p of parts) await row(t, p).getByRole('checkbox').check() }
const form = t => t.page.locator('aside[aria-label="Add a monitor"]')
const start = t => form(t).getByRole('button', { name: 'Add monitor' }).click()
const down = (forge, o) => w => { w.hosts = hosts().map(h => (h.forge === forge ? { forge: h.forge, host: h.host, at: h.at, ms: 900, isOk: false, ...o } : h)) }
const TOAST = { clip: '.toast', pad: 16 }
const said = (isOk, message) => ok({ isOk, message })
const only = async (t, q) => { const f = t.page.getByLabel('Filter PRs'); await f.fill(q); await f.blur() }
const TOP = [232, 92, 1208, 170]
const login = (cli, host, o) => ok({ logins: [{ cli, host, state: 'out', account: '', source: null, envVar: '', missingScopes: [], err: '', at: min(1), argv: [cli, 'auth', 'login', '--hostname', host], command: '', scopesArgv: [], install: '', isEnterprise: false, ...o }] })

export default {
  id: 'monitors-prs', name: 'Monitors: PRs', prefix: 'MonPR', hash: go({ screen: 'monitors', tab: 'prs' }), world,
  sections: [
    {
      id: 'table', title: 'Your pull requests', about: 'Open pull requests from GitHub and GitLab with their pipeline, reviews, branch and monitor. Open it from the PRs tab of Monitors.',
      code: ['screens/monitors.tsx', 'screens/pipe-status.tsx', 'screens/wheel.tsx', 'screens/wheel-model.ts'],
      boards: [
        { id: 'Mine', title: 'Pull requests you opened', when: 'You open the PRs tab. The ledger one has no clone on this machine, so no monitor started on its own.' },
        { id: 'Reviewer', title: 'Pull requests you review', when: 'You switch to Reviewer, where each row says how its review agent did.', act: async t => { await t.page.getByRole('radio', { name: /^Reviewer/ }).click() } },
        { id: 'Filter', title: 'Filtered', when: 'You type in the filter.', act: async t => { await t.page.getByLabel('Filter PRs').fill('export'); await t.page.getByLabel('Filter PRs').blur() } },
        { id: 'Filter-None', title: 'Nothing matches the filter', when: 'No pull request matches what you typed.', crop: [232, 130, 1208, 190], act: t => only(t, 'kafka') },
        { id: 'Mark-All', title: 'All marked at once', when: 'You tick the box in the table head, and the ones without a monitor are marked.', act: async t => { await t.page.getByLabel('Mark all').check() } },
        { id: 'Auto-No-Clone', title: 'Not started on its own: no clone', when: 'Monitors start by themselves, but this repository has no clone to work in.', crop: [232, 130, 1208, 190], act: t => only(t, 'refunds') },
        { id: 'Auto-Enough', title: 'Not started on its own: enough running', when: 'Twenty pull request monitors are running, the most that start on their own.', crop: [232, 130, 1208, 190], world: w => { w.prs.find(p => p.number === 322).autoStartWaits = 'Waits: 20 PR monitors are running, the most that start on their own' }, act: t => only(t, 'progress') },
        { id: 'Production-Question', title: 'Run on production?', when: 'You press Run on a pull request whose waiting job deploys to production.', crop: [232, 130, 1208, 190], world: w => { const p = w.prs.find(x => x.number === 42), x = w.pipes.at(-1); p.title = 'Move production to the new node pool'; p.pipeline = of('manual', { passed: 3, manual: 1, job: 'apply:prod' }); x.tally = T({ passed: 3, manual: 1, job: 'apply:prod' }); Object.assign(x.gates[0], { name: 'apply:prod', isProduction: true }) }, act: async t => { const f = t.page.getByLabel('Filter PRs'); await f.fill('node pool'); await f.blur(); await row(t, '/42').getByRole('button', { name: 'Run' }).click() } },
      ],
    },
    {
      id: 'refresh', title: 'Refresh and hosts', about: 'Dominus reads every host on a timer and when you press Refresh. A host it can’t read says why above the table.',
      code: ['screens/monitors.tsx', 'screens/logins.tsx', 'backend/daemon/monitors.ts'],
      boards: [
        { id: 'Fetching', title: 'Reading the hosts', when: 'You pressed Refresh and the hosts have not all answered.', world: w => { w.isRefreshing = true } },
        { id: 'Refreshed', title: 'Refreshed: toast', when: 'Every host answered.', ...TOAST, replies: { 'POST /v1/prs/refresh': said(true, 'Refreshed 2 hosts, 0 failed.') }, act: async t => { await t.button('Refresh').click() } },
        { id: 'Refresh-Failed', title: 'A host could not be read: toast', when: 'GitLab did not answer, so its last known merge requests stay.', replies: { 'POST /v1/prs/refresh': ok({ isOk: false, message: 'Refreshed 2 hosts, 1 failed.' }) }, world: down('gl', { why: 'failed', err: 'glab: dial tcp: lookup gitlab.acme.dev: no such host' }), act: async t => { await t.button('Refresh').click() } },
        { id: 'Logged-Out', title: 'Not logged in', when: 'GitLab refused the login, so its merge requests are gone from the list.', crop: TOP, world: w => { down('gl', { why: 'auth', err: 'HTTP 401', at: 0 })(w); w.prs = w.prs.filter(p => p.forge !== 'gl') } },
        { id: 'Token-Refused', title: 'An exported token was refused', when: 'GITLAB_TOKEN is set in the shell and GitLab refuses it.', crop: TOP, replies: { 'GET /v1/logins': login('glab', 'gitlab.acme.dev', { source: 'env', envVar: 'GITLAB_TOKEN' }) }, world: w => { down('gl', { why: 'auth', err: 'HTTP 401', at: 0 })(w); w.prs = w.prs.filter(p => p.forge !== 'gl') } },
        { id: 'Not-Installed', title: 'The command line tool is missing', when: 'glab is not installed on this machine.', crop: TOP, world: w => { down('gl', { why: 'missing', err: 'glab: command not found', at: 0 })(w); w.prs = w.prs.filter(p => p.forge !== 'gl') } },
        { id: 'Rate-Limited', title: 'Rate limited', when: 'GitHub asked Dominus to slow down, so what it read last stays.', crop: TOP, world: down('gh', { why: 'limited', err: 'HTTP 403: API rate limit exceeded', at: min(9) }) },
        { id: 'Rate-Limited-Empty', title: 'Rate limited before the first read', when: 'GitHub asked Dominus to slow down before it read anything.', crop: TOP, world: w => { down('gh', { why: 'limited', err: 'HTTP 403: API rate limit exceeded', at: 0 })(w); w.prs = w.prs.filter(p => p.forge !== 'gh') } },
        { id: 'Both-Down', title: 'Both hosts have a problem', when: 'GitHub is not logged in and GitLab did not answer.', crop: TOP, world: w => { w.hosts = hosts().map(h => ({ forge: h.forge, host: h.host, isOk: false, ms: 900, ...(h.forge === 'gh' ? { at: 0, why: 'auth', err: 'HTTP 401' } : { at: h.at, why: 'failed', err: 'glab: HTTP 503: Service Unavailable' }) })); w.prs = w.prs.filter(p => p.forge !== 'gh') } },
      ],
    },
    {
      id: 'attach', title: 'Add a monitor', about: 'Tick pull requests or press the plus on a row. The form starts one monitor for each.',
      code: ['screens/monitor-attach.tsx', 'backend/services/monitors/model.ts'],
      boards: [
        { id: 'Attach', title: 'Add a monitor to one pull request', when: 'You press the plus on a row.', act: async t => { await row(t, '/229').getByRole('button', { name: 'Add a monitor' }).click() } },
        { id: 'Attach-Many', title: 'Several, with every option changed', when: 'You tick two pull requests, change the options and write a brief.', act: async t => { await mark(t, '/229', '/131'); const f = form(t); await f.getByLabel('Comments', { exact: true }).uncheck(); await f.getByLabel('Rebase when behind', { exact: true }).uncheck(); await f.getByLabel('Ping on every comment').check(); await f.getByRole('radio', { name: '8h' }).check({ force: true }); await f.getByLabel('Model').selectOption('opus'); await f.getByLabel('Effort').selectOption('high'); await f.getByLabel('Brief').fill('The e2e job is flaky this week. Retry it once before you look into it.'); await f.getByLabel('Brief').blur() } },
        { id: 'Attach-Model', title: 'Choosing a model', when: 'You open the Model menu.', act: async t => { await mark(t, '/229'); await form(t).getByLabel('Model').click() } },
        { id: 'Attach-Effort', title: 'Choosing an effort', when: 'You open the Effort menu.', act: async t => { await mark(t, '/229'); await form(t).getByLabel('Effort').click() } },
        { id: 'Starting', title: 'Starting', when: 'You press Add monitor and the session is being launched.', crop: 'aside[aria-label="Add a monitor"]', pad: 12, replies: { 'POST /v1/monitors/pr': PENDING }, act: async t => { await mark(t, '/229'); await start(t) } },
        { id: 'Started', title: 'Started: toast', when: 'Both monitors started and the form closed.', replies: { 'POST /v1/monitors/pr': ok({ isOk: true, message: "Started 2 monitors on #229, !131; they show here once they’re watching" }) }, act: async t => { await mark(t, '/229', '/131'); await start(t) } },
        { id: 'No-Clone', title: 'Not started: toast', when: 'There is no clone of the repository on this machine.', replies: { 'POST /v1/monitors/pr': ok({ isOk: false, message: "Couldn’t start platform/ledger !12: no clone of platform/ledger on this machine" }) }, act: async t => { await mark(t, '/12'); await start(t) } },
        { id: 'Some-Started', title: 'One started, one not: toast', when: 'One of the two has no clone on this machine.', ...TOAST, replies: { 'POST /v1/monitors/pr': said(true, "Started a monitor on #229; it shows here once it’s watching · Couldn’t start platform/ledger !12: no clone of platform/ledger on this machine") }, act: async t => { await mark(t, '/229', '/12'); await start(t) } },
        { id: 'Started-One', title: 'One started: toast', when: 'You added a monitor to one pull request.', ...TOAST, replies: { 'POST /v1/monitors/pr': said(true, "Started a monitor on #229; it shows here once it’s watching") }, act: async t => { await mark(t, '/229', '/12'); await start(t) } },
        { id: 'Starting-Already', title: 'Already starting: toast', when: 'Another window started the same monitors a moment ago.', ...TOAST, replies: { 'POST /v1/monitors/pr': said(true, 'Starting 2 monitors…') }, act: async t => { await mark(t, '/229', '/12'); await start(t) } },
        { id: 'Watched-Already', title: 'Already watched: toast', when: 'Another window started a monitor on it first.', ...TOAST, replies: { 'POST /v1/monitors/pr': fail(409, 'A monitor already watches that PR: open it in Running') }, act: async t => { await mark(t, '/229', '/12'); await start(t) } },
        { id: 'PR-Gone', title: 'No longer in your list: toast', when: 'The pull request was closed while the form was open.', ...TOAST, replies: { 'POST /v1/monitors/pr': fail(404, 'Not in your PRs: https://github.com/acme/api/pull/229') }, act: async t => { await mark(t, '/229', '/12'); await start(t) } },
        { id: 'No-Plugin', title: 'The plugin is missing: toast', when: 'Claude Code does not have the Dominus plugin.', ...TOAST, replies: { 'POST /v1/monitors/pr': said(false, "Couldn’t start acme/api #229: the dominus Claude Code plugin isn’t installed: run ~/.local/share/dominus/current/install.sh") }, act: async t => { await mark(t, '/229', '/12'); await start(t) } },
      ],
    },
    {
      id: 'states', title: 'Empty, loading, failed and narrow', about: 'What the PRs tab shows when there is nothing to list, and in the smallest window.',
      code: ['screens/monitors.tsx'],
      boards: [
        { id: 'Empty', title: 'No pull requests', when: 'You have none open, or the filter matches none.', world: w => { w.prs = [] } },
        { id: 'Loading', title: 'Reading your pull requests', when: 'The tab has just opened and dominusd has not answered.', replies: { 'GET /v1/prs': PENDING } },
        { id: 'Failed', title: 'The list could not be read', when: 'dominusd answered with an error.', replies: { 'GET /v1/prs': fail(500, 'the PR cache can’t be read') } },
        { id: 'Narrow', title: 'The smallest window, with the form', when: 'The window is 960 wide and the form is open, so the table scrolls sideways.', size: [960, 600], act: async t => { await mark(t, '/229') } },
        { id: 'Narrow-Window', title: 'In a narrow window of its own', when: 'Monitors was popped out and its window is 620 wide.', size: [620, 700], hash: 'pop/page/monitors', act: async t => { await t.page.getByRole('button', { name: /^PRs/ }).click() } },
      ],
    },
  ],
}

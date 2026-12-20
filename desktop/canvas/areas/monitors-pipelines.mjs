import { ok, fail, PENDING, min, go } from '../world.mjs'
import { world as shared, T, pipe, onPr, SHA } from './monitors-data.mjs'

const BILL = 'gl:gitlab.acme.dev:platform/billing:70418', API = 'gh:github.com:acme/api:9188', REL = 'gh:github.com:acme/web:9182', NIGHT = 'gh:github.com:acme/api:9195'
const open = id => go({ screen: 'monitors', tab: 'pipelines', id })
const job = (p, id, name, state, o = {}) => ({ id, name, stage: '', state, isOptional: false, env: '', startedAt: ['manual', 'waiting', 'pending', 'skipped'].includes(state) ? 0 : min(30), seconds: 0, url: p.startsWith('gl') ? `https://gitlab.acme.dev/platform/billing/-/jobs/${id}` : `https://github.com/acme/api/actions/runs/9188/job/${id}`, gateKey: '', isProduction: /prod/.test(name), steps: [], can: null, scheduled: null, ...o })
const JOBS = {
  [BILL]: { isLive: false, jobs: [
    job(BILL, '70495', 'build', 'success', { stage: 'build', seconds: 94, can: 'again' }), job(BILL, '70496', 'lint', 'success', { stage: 'build', seconds: 31, can: 'again' }),
    job(BILL, '70501', 'test:unit', 'failed', { stage: 'test', seconds: 212, startedAt: min(33), can: 'retry' }), job(BILL, '70502', 'test:integration', 'failed', { stage: 'test', seconds: 388, startedAt: min(33), can: 'retry' }), job(BILL, '70503', 'test:mutation', 'failed', { stage: 'test', seconds: 640, isOptional: true, can: 'retry' }), job(BILL, '70504', 'test:contracts', 'success', { stage: 'test', seconds: 75, can: 'again' }), job(BILL, '70505', 'scan', 'canceled', { stage: 'test', seconds: 12, can: 'retry' }),
    job(BILL, '70506', 'package', 'waiting', { stage: 'release' }), job(BILL, '70507', 'deploy:staging', 'waiting', { stage: 'release' }), job(BILL, '70508', 'docs', 'skipped', { stage: 'release' }),
  ] },
  [API]: { isLive: true, jobs: [
    job(API, '4461', 'lint', 'success', { seconds: 41 }), job(API, '4462', 'types', 'success', { seconds: 88 }), job(API, '4463', 'unit', 'success', { seconds: 340 }),
    job(API, '4471', 'integration', 'running', { startedAt: min(6), steps: [['Set up job', 'success'], ['Run actions/checkout@v5', 'success'], ['Start Postgres', 'success'], ['Run the integration tests', 'running'], ['Upload the report', 'pending']].map(([name, state]) => ({ name, state })) }),
    job(API, '4472', 'e2e', 'pending'),
  ] },
  [REL]: { isLive: true, jobs: [
    job(REL, '5501', 'build', 'success', { seconds: 402 }), job(REL, '5502', 'test', 'success', { seconds: 655 }), job(REL, '5503', 'deploy staging', 'success', { seconds: 203 }),
    job(REL, '5530', 'deploy production', 'manual', { env: 'production', gateKey: `${REL}:deployment:71`, can: 'run' }),
  ] },
  [NIGHT]: { isLive: true, jobs: [
    job(NIGHT, '4610', 'load test', 'failed', { seconds: 301, startedAt: min(13), can: 'later' }), job(NIGHT, '4611', 'fuzz', 'running', { startedAt: min(12) }), job(NIGHT, '4612', 'migrations', 'running', { startedAt: min(12) }), job(NIGHT, '4613', 'audit', 'success', { seconds: 55 }),
  ] },
}
const text = lines => ({ lines: lines.map(l => (l.startsWith('!') ? { text: l.slice(1), isBad: true } : { text: l })), isCut: false })
const LOG = text(['Running with gitlab-runner 18.6.1 on ci-large-3', 'Preparing the "docker" executor', 'Using Docker image node:24-slim', 'Getting source from Git repository', 'Checking out d5e0179b as detached HEAD', '$ npm ci', 'added 812 packages in 21s', '$ npm test -- --project unit', '', ' ✓ src/reminders/schedule.test.ts (14 tests) 92ms', ' ✓ src/invoices/round.test.ts (31 tests) 140ms', ' ❯ src/reminders/send.test.ts (9 tests | 1 failed) 211ms', '   × sends one reminder for an invoice with three open lines', '', '!AssertionError: expected 3 calls, got 1', '    at src/reminders/send.test.ts:88:24', '', ' Tests  1 failed | 53 passed (54)', '!ERROR: Job failed: exit code 1'])
const LONG = { isCut: true, lines: Array.from({ length: 2000 }, (_, i) => (i === 1999 ? { text: 'ERROR: Job failed: exit code 1', isBad: true } : i === 1996 ? { text: 'Error: Timed out waiting for the ledger to answer on port 8443', isBad: true } : { text: `[${String(10 + Math.floor(i / 60) % 50).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}] posting batch ${4100 + i}: ${(i * 7) % 40 + 10} entries, ${(i * 13) % 90 + 10} ms` })) }
const liveGitlab = (w, o = {}) => { const j = w.jobs[BILL]; j.isLive = true; Object.assign(j.jobs[2], { state: 'running', startedAt: min(3), seconds: 0, can: 'cancel', ...o }); for (const k of [3, 4]) Object.assign(j.jobs[k], { state: k === 3 ? 'pending' : 'success', can: k === 3 ? 'cancel' : 'again', seconds: k === 3 ? 0 : 640 }); Object.assign(w.pipes.find(p => p.key === BILL), { state: 'running', broken: [], tally: T({ passed: 4, running: 1, waiting: 3, canceled: 1, job: 'test:unit' }) }) }
const pick = name => async t => { await t.page.locator('.pj-list').getByRole('button', { name: new RegExp(`^${name}, `) }).click(); await t.settle(150); await show(BILL)(t) }
const keyIn = path => decodeURIComponent(path.split('/')[3])

function world(w) {
  shared(w)
  w.jobs = structuredClone(JOBS)
  w.replies['GET /v1/pipelines/*/jobs'] = ({ path }) => ok({ key: keyIn(path), canCancel: w.jobs[keyIn(path)].isLive, canRetryAll: false, ...w.jobs[keyIn(path)] })
  w.replies['GET /v1/pipelines/*/jobs/*/log'] = ({ path }) => { const id = path.split('/')[5]; const j = w.jobs[keyIn(path)].jobs.find(x => x.id === id); return ok(['manual', 'waiting', 'pending', 'skipped'].includes(j.state) || (j.state === 'running' && keyIn(path).startsWith('gh')) ? { lines: [], isCut: false } : j.name === 'load test' ? text(['Run k6 run load/checkout.js', 'running (4m58s), 200/200 VUs', '!ERRO[0299] thresholds on metrics http_req_duration have been crossed', '!Error: Process completed with exit code 99.']) : j.name === 'build' ? text(['Running with gitlab-runner 18.6.1 on ci-large-3', '$ npm ci', 'added 812 packages in 21s', '$ npm run build', 'vite v8.0.2 building for production...', '✓ 1204 modules transformed.', '✓ built in 48.12s', 'Uploading artifacts... dist/', 'Job succeeded']) : j.name === 'integration' ? text(['Run npm run test:integration', 'Starting Postgres on port 5432', ' ✓ test/checkout/charge.test.ts (18 tests) 6.1s', ' ✓ test/checkout/hold.test.ts (7 tests) 3.4s', '!The operation was canceled.']) : LOG) }
  for (const pr of [['acme/api', 229, 'Set the session cookie path', 0], ['platform/billing', 131, 'Send one reminder for an overdue invoice', 1], ['acme/web', 318, 'Stream the CSV export', 0], ['acme/docs', 77, 'Document the webhook events', 0], ['acme/web', 322, 'Show progress while an export runs', 0]]) {
    const { pr: url } = onPr(pr[3], pr[0], pr[1])
    if (!w.prs.some(p => p.url === url)) w.prs.push({ ...w.prs[0], url, title: pr[2], repo: pr[0], number: pr[1], monitorKey: null })
  }
}
const card = (t, key) => t.page.locator(`[data-pipeline="${key}"]`)
const head = (t, key, name) => card(t, key).locator('.pipe-head').getByRole('button', { name, exact: true })
const pane = (t, name) => t.page.locator('.pj-pane').getByRole('button', { name, exact: true })
const show = key => async t => { await card(t, key).evaluate(e => { const l = e.closest('.pipe-list'); l.scrollTop += e.getBoundingClientRect().top - l.getBoundingClientRect().top - 24 }); await t.settle(60) }
const TOAST = { clip: '.toast', pad: 16 }
const CARD = key => ({ crop: `[data-pipeline="${key}"]`, pad: 10 })
const watch = async (t, link) => { await t.page.getByLabel('Pipeline to watch').fill(link); await t.button('Start watching').click() }
const ALL = ['mine', 'review', 'started', 'watched', 'branches']
const said = (isOk, message) => ok({ isOk, message })

export default {
  id: 'monitors-pipelines', name: 'Monitors: pipelines', prefix: 'MonPipe', hash: go({ screen: 'monitors', tab: 'pipelines' }), world,
  sections: [
    {
      id: 'list', title: 'The list of pipelines', about: 'One row for each pipeline, with a wheel of its jobs, what matters most and the one thing you can do about it. The checkboxes choose which kinds are listed.',
      code: ['screens/pipelines-tab.tsx', 'screens/pipe-status.tsx', 'screens/pipe-act-model.ts', 'screens/wheel.tsx'],
      boards: [
        { id: 'List', title: 'Every state a pipeline can be in', when: 'You open the Pipelines tab.', size: [1440, 940] },
        { id: 'All-Kinds', title: 'Every kind ticked', when: 'You also tick the pull requests a monitor watches, and branches and tags.', size: [1440, 1180], world: w => { w.setting('monitors.pipelines.show', ALL); w.pipes.push(pipe('acme/web', 9160, { number: 1198, ref: 'renovate/vite-8', sha: '5d1e09acb7', ...onPr(false, 'acme/web', 305), trigger: 'pr', tally: T({ passed: 2, running: 3, waiting: 1, job: 'build' }), at: min(6), from: ['watched'] }), pipe('acme/web', 9199, { number: 1211, sha: SHA.m1, trigger: 'push', state: 'pending', at: min(0), from: ['branches'] }), pipe('platform/billing', 70366, { forge: 'gl', ref: 'v3.2.0', sha: '88c1d4f20b', trigger: 'tag', state: 'passed', tally: T({ passed: 12 }), at: min(22), from: ['branches'] })) } },
        { id: 'None-Ticked', title: 'No kind ticked', when: 'You untick every kind.', world: w => { w.setting('monitors.pipelines.show', []); w.pipes = [] } },
        { id: 'Filter', title: 'Filtered', when: 'You type a job, a ref or a project.', act: async t => { await t.page.getByLabel('Filter pipelines').fill('billing'); await t.page.getByLabel('Filter pipelines').blur() } },
        { id: 'Filter-None', title: 'Nothing matches the filter', when: 'No pipeline matches what you typed.', crop: [232, 92, 1208, 170], act: async t => { await t.page.getByLabel('Filter pipelines').fill('kafka'); await t.page.getByLabel('Filter pipelines').blur() } },
        { id: 'Show-Failed', title: 'A tick that was not saved: toast', when: 'The settings file could not be written, so the checkbox goes back.', replies: { 'PATCH /v1/settings': fail(500, "Couldn't write settings.json: EACCES: permission denied") }, act: async t => { await t.page.getByLabel('Branches and tags').click() } },
        { id: 'Hidden', title: 'Hidden, with Undo last', when: 'You press Hide on a pipeline.', replies: { 'POST /v1/pipelines/*/dismiss': ok(null) }, act: async t => { t.w.pipes = t.w.pipes.filter(p => p.project !== 'acme/docs'); await card(t, 'gh:github.com:acme/docs:9166').getByRole('button', { name: 'Hide' }).click() } },
      ],
    },
    {
      id: 'jobs', title: 'Jobs and their logs', about: 'Open a pipeline to see its jobs by stage, with the log of the one you pick on the right. It opens on the job that needs you.',
      code: ['screens/pipeline-jobs.tsx', 'screens/pipeline-jobs-model.ts', 'backend/services/monitors/jobs.ts'],
      boards: [
        { id: 'Jobs', title: 'Jobs of a failed GitLab pipeline', when: 'You open a pipeline with failed jobs.', hash: open(BILL), act: show(BILL) },
        { id: 'Jobs-Running', title: 'A running GitHub job', when: 'GitHub keeps the log until the job ends, so its steps show.', hash: open(API), ...CARD(API) },
        { id: 'Jobs-Manual', title: 'A job that waits for you', when: 'The production deployment needs your approval, so its log is empty.', hash: open(REL), ...CARD(REL), act: show(REL) },
        { id: 'Log-Long', title: 'A long log, cut short', when: 'The log is longer than the 2000 lines that Dominus keeps.', hash: open(BILL), ...CARD(BILL), replies: { 'GET /v1/pipelines/*/jobs/*/log': ok(LONG) }, act: async t => { await t.page.locator('.pj-log').evaluate(e => { e.scrollTop = 0 }); await show(BILL)(t) } },
        { id: 'Log-Loading', title: 'Reading the log', when: 'The log has not arrived.', hash: open(BILL), ...CARD(BILL), replies: { 'GET /v1/pipelines/*/jobs/*/log': PENDING } },
        { id: 'Log-Failed', title: 'The log could not be read', when: 'GitLab did not answer.', hash: open(BILL), ...CARD(BILL), replies: { 'GET /v1/pipelines/*/jobs/*/log': fail(502, 'glab: HTTP 503: Service Unavailable') } },
        { id: 'Log-Live', title: 'A running GitLab job', when: 'GitLab sends the log while the job runs, and the job can be canceled.', hash: open(BILL), ...CARD(BILL), world: w => liveGitlab(w), replies: { 'GET /v1/pipelines/*/jobs/*/log': ok(text(['Running with gitlab-runner 18.6.1 on ci-large-3', '$ npm ci', 'added 812 packages in 21s', '$ npm test -- --project unit', ' ✓ src/reminders/schedule.test.ts (14 tests) 92ms'])) }, act: show(BILL) },
        { id: 'Log-First', title: 'Waiting for the first line', when: 'A GitLab job has just started.', hash: open(BILL), ...CARD(BILL), world: w => liveGitlab(w, { startedAt: min(0) }), replies: { 'GET /v1/pipelines/*/jobs/*/log': ok({ lines: [], isCut: false }) }, act: show(BILL) },
        { id: 'Log-Not-Started', title: 'A job that has not started', when: 'You pick a job of a later stage.', hash: open(BILL), ...CARD(BILL), act: pick('package') },
        { id: 'Log-Skipped', title: 'A skipped job', when: 'You pick a job that the pipeline skipped.', hash: open(BILL), ...CARD(BILL), act: pick('docs') },
        { id: 'Log-None', title: 'A job without a log', when: 'The job ended and wrote nothing.', hash: open(BILL), ...CARD(BILL), replies: { 'GET /v1/pipelines/*/jobs/*/log': ok({ lines: [], isCut: false }) }, act: pick('scan') },
        { id: 'Job-Passed', title: 'A passed job you can run again', when: 'You pick a job that passed.', hash: open(BILL), ...CARD(BILL), act: pick('build') },
        { id: 'Job-Gone', title: 'A job that is gone', when: 'The job was removed from GitLab while you had it open.', hash: open(BILL), ...CARD(BILL), replies: { 'GET /v1/pipelines/*/jobs/*/log': fail(404, 'That job is gone.') } },
        { id: 'Jobs-Loading', title: 'Reading the jobs', when: 'You open a pipeline and its jobs have not arrived.', hash: open(BILL), ...CARD(BILL), replies: { 'GET /v1/pipelines/*/jobs': PENDING } },
        { id: 'Jobs-Failed', title: 'The jobs could not be read', when: 'GitLab did not answer.', hash: open(BILL), replies: { 'GET /v1/pipelines/*/jobs': fail(502, 'glab: HTTP 503: Service Unavailable') } },
        { id: 'Jobs-None', title: 'A pipeline without jobs', when: 'GitHub created the run but has not added a job.', hash: open('gh:github.com:acme/web:9191'), ...CARD('gh:github.com:acme/web:9191'), replies: { 'GET /v1/pipelines/*/jobs': ok({ key: 'gh:github.com:acme/web:9191', isLive: true, canCancel: true, canRetryAll: false, jobs: [] }) }, act: show('gh:github.com:acme/web:9191'), world: w => { w.pipes.find(p => p.id === 9191).tally = T({}) } },
      ],
    },
    {
      id: 'act', title: 'Retry, run and cancel', about: 'What you can do to a job, from its row or beside its log. A production job asks once more.',
      code: ['screens/pipe-status.tsx', 'screens/pipeline-jobs.tsx', 'backend/daemon/monitors.ts', 'backend/services/monitors/retry.ts'],
      boards: [
        { id: 'Retried', title: 'Retried: toast', when: 'You retry a failed job from its row.', replies: { 'POST /v1/pipelines/*/jobs/*/retry': () => said(true, 'Retried lint') }, act: async t => { const p = t.w.pipes.find(x => x.id === 9180); Object.assign(p, { state: 'running', broken: [], tally: T({ passed: 4, running: 1, job: 'lint' }) }); await head(t, p.key, 'Retry').click() } },
        { id: 'Retrying', title: 'Retrying', when: 'You press Retry beside the log and GitLab has not answered.', hash: open(BILL), ...CARD(BILL), replies: { 'POST /v1/pipelines/*/jobs/*/retry': PENDING }, act: async t => { await pane(t, 'Retry').click(); await show(BILL)(t) } },
        { id: 'Retrying-Row', title: 'Retrying from the row', when: 'You press Retry on a closed pipeline and GitHub has not answered.', crop: '[data-pipeline="gh:github.com:acme/api:9180"]', pad: 10, replies: { 'POST /v1/pipelines/*/jobs/*/retry': PENDING }, act: async t => { await head(t, 'gh:github.com:acme/api:9180', 'Retry').click() } },
        { id: 'Retry-Failed', title: 'Retry refused: toast', when: 'Your GitLab role may not retry jobs.', hash: open(BILL), replies: { 'POST /v1/pipelines/*/jobs/*/retry': said(false, "Couldn't retry test:unit: glab: 403 Forbidden (HTTP 403)") }, act: async t => { await pane(t, 'Retry').click(); await show(BILL)(t) } },
        { id: 'Retried-All', title: 'All failed jobs retried: toast', when: 'You press Retry on a row with two failed jobs.', ...TOAST, replies: { 'POST /v1/pipelines/*/retry': said(true, 'Retried the failed jobs on !131') }, act: async t => { await head(t, BILL, 'Retry').click() } },
        { id: 'Job-Moved', title: 'The job moved on: toast', when: 'Someone else retried it before you did.', ...TOAST, hash: open(BILL), replies: { 'POST /v1/pipelines/*/jobs/*/retry': said(false, 'test:unit changed since it was shown, so nothing was done.') }, act: async t => { await pane(t, 'Retry').click() } },
        { id: 'Pipeline-Gone', title: 'The pipeline is gone: toast', when: 'The pipeline left the list while you had it open.', ...TOAST, hash: open(BILL), replies: { 'POST /v1/pipelines/*/jobs/*/retry': fail(404, 'That pipeline is gone.') }, act: async t => { await pane(t, 'Retry').click() } },
        { id: 'Retry-Later', title: 'A retry that waits: toast', when: 'GitHub only retries once the whole run has ended, so it can still be undone.', hash: open(NIGHT), replies: { 'POST /v1/pipelines/*/jobs/*/retry': ok({ isOk: true, message: 'load test will be retried when the run ends' }) }, world: w => { const p = w.pipes.find(x => x.key === NIGHT); p.broken[0].scheduled = null }, act: async t => { t.reply('POST /v1/pipelines/*/jobs/*/retry', () => { t.w.pipes.find(x => x.key === NIGHT).broken[0].scheduled = '1797720-retry-11aa'; Object.assign(t.w.jobs[NIGHT].jobs[0], { can: null, scheduled: '1797720-retry-11aa' }); return said(true, 'load test will be retried when the run ends') }); await pane(t, 'Retry when the run ends').click(); await t.settle(300) } },
        { id: 'Retry-Undone', title: 'The retry was called off: toast', when: 'You press Undo on a retry that waits for the run to end.', ...TOAST, replies: { 'POST /v1/proposals/*/reject': said(true, 'Canceled before it ran') }, act: async t => { await head(t, NIGHT, 'Undo').click() } },
        { id: 'Production-Row', title: 'Run on production? In the row', when: 'You press Run on a closed pipeline.', crop: `[data-pipeline="${REL}"]`, pad: 10, act: async t => { await head(t, REL, 'Run').click() } },
        { id: 'Production-Job', title: 'Run on production? Beside the log', when: 'You press Run while the pipeline is open.', hash: open(REL), ...CARD(REL), act: async t => { await head(t, REL, 'Run').click(); await show(REL)(t) } },
        { id: 'Production-Retry', title: 'Retrying a production job', when: 'You press Retry on a failed deployment to production.', hash: open(REL), ...CARD(REL), world: w => { const p = w.pipes.find(x => x.key === REL); Object.assign(p, { state: 'failed', gates: [], tally: T({ passed: 3, failed: 1, job: 'deploy production' }), broken: [{ id: '5530', name: 'deploy production', stage: '', isProduction: true, scheduled: null }] }); w.jobs[REL].isLive = false; Object.assign(w.jobs[REL].jobs[3], { state: 'failed', startedAt: min(9), seconds: 48, can: 'retry', gateKey: '', env: '' }) }, replies: { 'GET /v1/pipelines/*/jobs/*/log': ok(text(['Run ./deploy.sh production', 'Rolling out v2.14.0 to 6 pods', '!Error: 2 of 6 pods did not become ready in 45s', '!Error: Process completed with exit code 1.'])) }, act: async t => { await pane(t, 'Retry').click(); await show(REL)(t) } },
        { id: 'Ran', title: 'Approved: toast', when: 'You press Run it and the deployment starts.', hash: open(REL), act: async t => { t.reply('POST /v1/pipelines/*/gates/*/run', () => { const p = t.w.pipes.find(x => x.key === REL); Object.assign(p, { state: 'running', gates: [], tally: T({ passed: 3, running: 1, job: 'deploy production' }) }); Object.assign(t.w.jobs[REL].jobs[3], { state: 'running', startedAt: min(0), can: null, gateKey: '', env: '', steps: [{ name: 'Set up job', state: 'running' }] }); return said(true, 'Approved the deployment to production on v2.14.0') }); await head(t, REL, 'Run').click(); await pane(t, 'Run it').click(); await show(REL)(t); await t.settle(300) } },
        { id: 'Ran-Job', title: 'A manual job started: toast', when: 'You press Run on a GitLab job that waits.', ...TOAST, replies: { 'POST /v1/pipelines/*/gates/*/run': said(true, 'Ran e2e:browsers on !128') }, act: async t => { await head(t, 'gl:gitlab.acme.dev:platform/billing:70390', 'Run').click() } },
        { id: 'Run-Failed', title: 'Run refused: toast', when: 'Your token may not approve deployments.', ...TOAST, hash: open(REL), replies: { 'POST /v1/pipelines/*/gates/*/run': said(false, "Couldn't run production: gh: Resource not accessible by personal access token (HTTP 403)") }, act: async t => { await head(t, REL, 'Run').click(); await pane(t, 'Run it').click() } },
        { id: 'Run-Changed', title: 'Changed before it ran: toast', when: 'Someone else started the job while the question was open.', ...TOAST, hash: open(REL), replies: { 'POST /v1/pipelines/*/gates/*/run': said(false, "production changed since it was shown (in_progress), so it didn't run; r refreshes") }, act: async t => { await head(t, REL, 'Run').click(); await pane(t, 'Run it').click() } },
        { id: 'Run-Gone', title: 'The manual job is gone: toast', when: 'The pipeline was run again and has new jobs.', ...TOAST, hash: open(REL), replies: { 'POST /v1/pipelines/*/gates/*/run': fail(404, 'That manual job is gone.') }, act: async t => { await head(t, REL, 'Run').click(); await pane(t, 'Run it').click() } },
        { id: 'Canceled', title: 'Canceled: toast', when: 'You press Cancel run on a running pipeline.', hash: open(API), act: async t => { t.reply('POST /v1/pipelines/*/cancel', () => { Object.assign(t.w.pipes.find(x => x.key === API), { state: 'canceled', tally: T({ passed: 3, canceled: 2, job: 'integration' }) }); t.w.jobs[API].isLive = false; for (const j of t.w.jobs[API].jobs) j.state === 'success' ? (j.can = 'again') : Object.assign(j, { state: 'canceled', steps: [], can: 'retry', seconds: j.startedAt ? 372 : 0 }); return said(true, 'Canceled the pipeline on #231') }); await t.button('Cancel run').click(); await t.settle(300) } },
        { id: 'Job-Canceled', title: 'One job canceled: toast', when: 'You press Cancel job on a running GitLab job.', ...TOAST, hash: open(BILL), world: w => liveGitlab(w), replies: { 'POST /v1/pipelines/*/jobs/*/cancel': said(true, 'Canceled test:unit') }, act: async t => { await pane(t, 'Cancel job').click() } },
        { id: 'Cancel-Failed', title: 'Cancel refused: toast', when: 'GitHub did not accept the cancel.', ...TOAST, hash: open(API), replies: { 'POST /v1/pipelines/*/cancel': said(false, "Couldn't cancel the pipeline on #231: gh: Resource not accessible by personal access token (HTTP 403)") }, act: async t => { await t.button('Cancel run').click() } },
      ],
    },
    {
      id: 'watch', title: 'Watch a pipeline by its link', about: 'The bar at the bottom starts a monitor on any pipeline you can read.',
      code: ['screens/monitor-attach.tsx', 'backend/services/monitors/pipelines.ts'],
      boards: [
        { id: 'Watched', title: 'Watching: toast', when: 'You paste a run link and press Start watching.', replies: { 'POST /v1/monitors/pipeline': said(true, "Started a pipeline monitor on acme/infra #9144; it shows here once it's watching") }, act: t => watch(t, 'https://github.com/acme/infra/actions/runs/9144') },
        { id: 'Watch-Ready', title: 'A link pasted in', when: 'You paste a run link, so Start watching turns on.', crop: 'footer:has([aria-label="Pipeline to watch"])', pad: 10, act: async t => { const f = t.page.getByLabel('Pipeline to watch'); await f.fill('platform/billing@main'); await f.blur() } },
        { id: 'Watch-Starting', title: 'Starting to watch', when: 'You pressed Start watching and the session is being launched.', crop: 'footer:has([aria-label="Pipeline to watch"])', pad: 10, replies: { 'POST /v1/monitors/pipeline': PENDING }, act: t => watch(t, 'https://github.com/acme/infra/actions/runs/9144') },
        { id: 'Watch-Bad-Link', title: 'Not a pipeline: toast', when: 'You paste a link that is not a pipeline.', replies: { 'POST /v1/monitors/pipeline': fail(422, 'Paste a pipeline URL, or project@ref', [{ field: 'target', message: 'Paste a pipeline URL, or project@ref' }]) }, act: t => watch(t, 'https://github.com/acme/infra/issues/12') },
        { id: 'Watch-Failed', title: 'The watch did not start: toast', when: 'Claude Code does not have the Dominus plugin.', ...TOAST, replies: { 'POST /v1/monitors/pipeline': said(false, "Couldn't start a monitor on acme/infra #9144: the dominus Claude Code plugin isn't installed: run ~/.local/share/dominus/current/install.sh") }, act: async t => { await watch(t, 'https://github.com/acme/infra/actions/runs/9144') } },
        { id: 'Watch-Already', title: 'Already starting: toast', when: 'Another window started the same watch a moment ago.', ...TOAST, replies: { 'POST /v1/monitors/pipeline': said(true, 'Starting a monitor…') }, act: async t => { await watch(t, 'https://github.com/acme/infra/actions/runs/9144') } },
      ],
    },
    {
      id: 'states', title: 'Empty, loading, failed and narrow', about: 'What the Pipelines tab shows when there is nothing to list, and in the smallest window.',
      code: ['screens/pipelines-tab.tsx', 'app.css'],
      boards: [
        { id: 'Empty', title: 'No pipelines', when: 'None of the ticked kinds has a pipeline, or the filter matches none.', world: w => { w.pipes = [] } },
        { id: 'Loading', title: 'Reading pipelines', when: 'The tab has just opened and dominusd has not answered.', replies: { 'GET /v1/pipelines': PENDING } },
        { id: 'First-Read', title: 'Reading a kind for the first time', when: 'You ticked a kind and its pipelines are still being read.', world: w => { w.pipes = []; w.isRefreshing = true } },
        { id: 'Failed', title: 'The list could not be read', when: 'dominusd answered with an error.', replies: { 'GET /v1/pipelines': fail(500, 'the pipeline cache can’t be read') } },
        { id: 'Narrow', title: 'The smallest window', when: 'The window is 960 wide, so the run number goes away.', size: [960, 600] },
        { id: 'Narrow-Jobs', title: 'Jobs above the log', when: 'Monitors is in its own window and that window is narrow.', size: [620, 820], hash: 'pop/page/monitors', act: async t => { await t.page.getByRole('button', { name: /^Pipelines/ }).click(); await card(t, BILL).getByRole('button', { name: /^Jobs of/ }).click(); await t.settle(300); await show(BILL)(t) } },
      ],
    },
  ],
}

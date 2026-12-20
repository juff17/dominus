import { ok, fail, PENDING, min, hour, go, agent } from '../world.mjs'
import { world, rows, ask, settle, agentOf, monOf, without, recount, T, ev, runOf, chat, pipe, onPr, gate, ASK, DIFFS, SHA, URL231, RUN_WEB } from './monitors-data.mjs'

const at = id => go({ screen: 'monitors', tab: 'running', id })
const M231 = at('a-mon-231:b2')
const PANE = 'aside[aria-label="Selected monitor"]'
const LIST = 'section[aria-label="Running monitors"]'
const EVENTS = '.split-pane.top'
const stop = async (t, done) => {
  await t.page.locator(PANE).getByRole('button', { name: 'More actions' }).click()
  await t.page.getByRole('menuitem', { name: /Stop monitor/ }).click()
  if (done) await t.page.getByRole('alertdialog').getByRole('button', { name: 'Stop monitor' }).click()
}
const NAME = 'PR #231 pipeline, rebase state, comments'
const TOAST = { clip: '.toast', pad: 16 }
const said = (isOk, message) => ok({ isOk, message })
const PANEL = { crop: '.run-approval', pad: 12 }
const onlyEvents = async t => { await t.button('Events only').click() }
const ciOf = (tally, o = {}) => pipe('acme/api', 9188, { number: 812, ref: 'ENG-412-retry-checkouts', sha: SHA.s2, state: 'failed', tally, at: min(22), ...onPr(false, 'acme/api', 231), ...o })
const swap = (w, p) => { w.pipes = [p, ...w.pipes.filter(x => x.key !== p.key && x.id !== 9188)] }
const history = (w, id, runs) => { const m = monOf(w, id); m.history = runs; m.event = runs.at(-1).events.at(-1) ?? null; for (const r of w.rows) if (r.key === m.key) r.lastEvent = m.event }
const merged = w => {
  const m = monOf(w, 'a-mon-231')
  const tail = 'build ✓ · staging ✓ · production ⏸'
  history(w, 'a-mon-231', [m.history[0], { ...m.history[1], events: [...m.history[1].events, ev('pipeline', `passed for ${SHA.s2.slice(0, 8)} in 12m, 0 of 5 checks failed | lint ✓ · types ✓ · unit ✓ · integration ✓ · e2e ✓`, min(19)), ev('merged', URL231, min(16)), ev('after', `following main for ${SHA.main.slice(0, 8)} until it finishes`, min(16)), ev('stage', `build passed for ${SHA.main.slice(0, 8)} | build ✓ · staging ⏳ · production`, min(11)), ev('manual', `production (stage production) is waiting for someone to run it id=5561 https://github.com/acme/api/actions/runs/9201/job/5561 | ${tail}`, min(4))] }])
  w.snapshot.families[0].state = 'merged'
  w.prs = w.prs.filter(p => p.number !== 231)
  const deploy = pipe('acme/api', 9201, { name: 'Deploy', number: 88, sha: SHA.main, trigger: 'push', state: 'manual', tally: T({ passed: 2, manual: 1, job: 'production' }), at: min(16), from: ['started'] })
  deploy.gates = [gate(deploy, '71', 'deployment', 'production', { env: 'production' })]
  swap(w, deploy)
  chat(w, 'a-mon-231', 'Production waits for you on main.', 'production is waiting')
  ask(w)
  monOf(w, 'a-mon-231').state = 'watching'
}
const brokenRun = (w, scheduled = null) => {
  const m = monOf(w, 'a-mon-231')
  const job = { id: '4471', name: 'integration', stage: '', isProduction: false, scheduled }
  history(w, 'a-mon-231', [m.history[0], { ...m.history[1], events: [...m.history[1].events, ev('failed', 'integration id=4471 https://github.com/acme/api/actions/runs/9188/job/4471 | lint ✓ · types ✓ · unit ✓ · integration ✗ · e2e', min(3))] }])
  const tally = T({ passed: 3, failed: 1, running: scheduled ? 1 : 0, waiting: scheduled ? 0 : 0, canceled: scheduled ? 0 : 1, job: 'integration' })
  w.prs[0].pipeline = { state: 'failed', job: 'integration', done: 4, total: 5, tally }
  swap(w, ciOf(tally, { state: scheduled ? 'running' : 'failed', broken: [job] }))
  ask(w)
}
const allEvents = isWhole => w => {
  const L = 'lint ✓ · types ✓ · unit ✓ · e2e ✓'
  history(w, 'a-mon-231', [
    runOf('b1', hour(9), [ev('setup', "cannot read the pipeline on github.com through gh: gh is not installed", hour(9))], { reason: `Monitor "${NAME}" exited with code 2`, at: hour(9) }),
    runOf('b2', hour(8), [ev('auth', 'log in again with gh auth login --hostname github.com (HTTP 401: Bad credentials)', hour(8))], { reason: `Monitor "${NAME}" exited with code 2`, at: hour(8) }),
    runOf('b3', hour(6), [
      ev('watch', `attached ${URL231} "Retry failed checkouts with backoff", branch ENG-412-retry-checkouts -> main, head ${SHA.s1}, remote origin, 0 open comment(s), polling every 60s`, hour(6)),
      ev('settings', 'retries off: don’t propose one, manual jobs off: don’t propose one, nor a deployment'.replace(/’/g, "'"), min(352)),
      ev('comment', '@sam: "Can we log the attempt number too?" id=88090 https://github.com/acme/api/pull/231#issuecomment-88090', min(349)),
      ev('approval', 'reply 1797702-reply-77d0 (ENG-412 · Reply: @sam) approved: Posted the reply to @sam', min(345)),
      ev('review', '@sam COMMENTED https://github.com/acme/api/pull/231#pullrequestreview-5498', min(343)),
      ev('stuck', 'e2e has waited 15 min for a runner id=4475 https://github.com/acme/api/actions/runs/9170/job/4475', min(340)),
      ev('failed', 'unit id=4471 https://github.com/acme/api/actions/runs/9170/job/4471', min(330)),
      ev('pipeline', `passed for ${SHA.s1.slice(0, 8)} in 22m, 0 of 4 checks failed | ${L}`, min(318)),
      ev('error', '3 polls in a row failed: HTTP 502: Bad Gateway', min(300)),
    ], { reason: 'restarted', at: min(290) }),
    runOf('b4', min(280), [
      ev('watch', `resumed ${URL231} "Retry failed checkouts with backoff", branch ENG-412-retry-checkouts -> main, head ${SHA.s1}, remote origin, 0 open comment(s), polling every 60s`, min(280)),
      ev('comment', '@amy on src/checkout/retry.ts:41: "Should this give up after the third try?" id=88121 https://github.com/acme/api/pull/231#discussion_r88121', min(262)),
      ev('review', '@amy CHANGES_REQUESTED https://github.com/acme/api/pull/231#pullrequestreview-5512', min(261)),
      ev('behind', 'ENG-412-retry-checkouts is 3 commit(s) behind main', min(240)),
      ev('conflict', 'ENG-412-retry-checkouts has merge conflicts with main', min(236)),
      ev('push', `head moved to ${SHA.s2.slice(0, 8)}`, min(210)),
      ev('superseded', "withdrew 1 waiting approval(s) for an older head's pipeline: 1797709-retry-a1", min(210)),
      ev('approval', 'reply 1797710-reply-5f2a (ENG-412 · Reply: @amy on src/checkout/retry.ts:41) approved: Posted the reply to @amy', min(205)),
      ev('stage', `lint passed for ${SHA.s2.slice(0, 8)} | lint ✓ · types ⏳ · unit · e2e`, min(204)),
      ...(isWhole ? [ev('merged', URL231, min(90)),
      ev('after', `following main for ${SHA.main.slice(0, 8)} until it finishes`, min(90)),
      ev('manual', 'production (stage production) is waiting for someone to run it id=5561 https://github.com/acme/api/actions/runs/9201/job/5561 | build ✓ · staging ✓ · production ⏸', min(61)),
      ev('done', `the pipeline on main passed for ${SHA.main.slice(0, 8)}, so the watch ends`, min(44))] : []),
    ]),
  ])
  ask(w)
  chat(w, 'a-mon-231', isWhole ? 'The release is out on main. The watch has ended.' : 'Lint passed on the new head. The rest is still running.', isWhole ? 'the pipeline on main passed' : 'lint passed')
}
const standIn = (id, agentId, o) => ({ key: `${o.standIn === 'gone' ? 'gone' : 'left'}:${id}`, agentId, kind: 'pr', state: 'action', group: 'needs', startedAt: min(26), lastEvent: null, ended: null, handed: [], forge: 'gh', ...o })
const jiraAsk = () => ({ row: 'r231', summary: { id: '1797718-jira-04be', kind: 'jira', status: 'pending', at: min(3), title: 'ENG-412 · Jira comment: 2 screenshots', headline: { subject: 'ENG-412', action: 'Jira comment', detail: '2 screenshots', ref: '' }, preview: 'Tested the retry on staging with a declined card and a gateway timeout.', agentId: 'a-checkout', isRunning: false, isEditable: true, isOnApprovals: true, canAlways: true, result: null, work: { repo: 'api', forge: '', mr: { ref: '#231', title: 'Retry failed checkouts with backoff', url: URL231 }, ticket: 'ENG-412', branch: 'ENG-412-retry-checkouts', base: '', worktree: 'ENG-412-retry-checkouts', agent: 'Retry failed checkouts' } }, detail: {} })
const pipeEvents = w => {
  const tail = 'build ✓ · test ✗ · deploy staging'
  const job = `${RUN_WEB}/job`
  history(w, 'a-mon-web', [
    runOf('b1', hour(3), [ev('busy', `${RUN_WEB} is already being watched by session 4f0c`, hour(3))], { reason: 'Monitor "acme/web release run" stream ended', at: hour(3) }),
    runOf('b2', min(140), [ev('watch', `attached ${RUN_WEB} "Release" on v2.14.0 at ${SHA.m1.slice(0, 8)}, in progress, until it fails, polling every 60s | build ⏳ · test · deploy staging`, min(140)), ev('stage', 'build passed | build ✓ · test ⏳ · deploy staging', min(131)), ev('failed', `test id=5502 ${job}/5502 | ${tail}`, min(122)), ev('stopped', `test failed, so the watch ends as asked (until it fails) id=5502 ${job}/5502 | ${tail}`, min(122))], { reason: 'Monitor "acme/web release run" stream ended', at: min(122) }),
    runOf('b3', min(90), [ev('watch', `resumed ${RUN_WEB} "Release" on v2.14.0 at ${SHA.m1.slice(0, 8)}, in progress, until it finishes, polling every 60s | build ✓ · test ⏳ · deploy staging`, min(90)), ev('superseded', `a newer push replaced this pipeline (9190), so the watch ends and its waiting approvals are withdrawn ${RUN_WEB} | build ✓ · test ⏳ · deploy staging`, min(74))], { reason: 'Monitor "acme/web release run" stream ended', at: min(74) }),
    runOf('b4', min(40), [ev('watch', `attached ${RUN_WEB} "Release" on v2.14.0 at ${SHA.m1.slice(0, 8)}, in progress, until it finishes, polling every 60s | build ✓ · test ⏳ · deploy staging`, min(40)), ev('unwatched', 'stopped by the user from Monitors; do not re-arm', min(12))]),
  ])
  ask(w)
}
const failReply = w => { const p = w.snapshot.proposals.find(x => x.kind === 'reply'); const bad = { status: 'failed', canAlways: false, result: { isOk: false, message: 'gh: Resource not accessible by personal access token (HTTP 403)', at: min(1) } }; Object.assign(p, bad); Object.assign(w.details[p.id], bad) }
const others = w => {
  const tester = agent({ id: 'a-test-231', title: 'Test ENG-412', repo: 'api', role: 'tester', state: 'done', cmd: 'All five cases pass.', since: hour(2) })
  w.snapshot.agents.push(tester)
  Object.assign(agentOf(w, 'a-checkout'), { isStopped: true, state: 'idle', lane: null })
  Object.assign(agentOf(w, 'a-rev-231'), { state: 'idle', lane: 'idle', since: min(50) })
  w.snapshot.families[0].agents.splice(2, 0, { id: 'a-test-231', title: tester.title, role: 'tester', part: 'reviewer', isLive: true })
  w.snapshot.families[0].agents.unshift({ id: 'a-old', title: 'First try', role: null, part: 'author', isLive: false })
  w.prs[0].branch = { state: 'conflict', behind: null }
  monOf(w, 'a-mon-231').state = 'stale'
  w.mon.r231.state = 'stale'
  monOf(w, 'a-mon-web').state = 'action'
  w.mon.web.state = 'action'
  ask(w)
}
const standIns = w => {
  const a = ASK.push231(), b = ASK.reply231(), c = ASK.push231()
  const put = (x, id, o, pr, work) => { Object.assign(x.summary, { id, ...o }); Object.assign(x.summary.headline, { subject: work.ticket || work.branch, ref: work.mr.ref }); x.summary.title = `${x.summary.headline.subject} · ${x.summary.headline.action}: ${x.summary.headline.detail}`; x.summary.work = { ...x.summary.work, ...work }; x.detail.pr = { ...x.detail.pr, ...pr } }
  put(a, '1797690-push-aa10', { agentId: 'a-login', at: min(26) }, { url: 'https://github.com/acme/api/pull/229', number: 229, ref: '#229' }, { ticket: '', branch: 'login-cookie-path', mr: { ref: '#229', title: 'Set the session cookie path', url: 'https://github.com/acme/api/pull/229' }, agent: 'Login cookie path' })
  put(b, '1797691-reply-bb20', { agentId: null, at: min(48) }, { url: 'https://github.com/acme/web/pull/318', project: 'acme/web', repo: 'web', number: 318, ref: '#318' }, { repo: 'web', ticket: '', branch: 'csv-export-stream', mr: { ref: '#318', title: 'Stream the CSV export', url: 'https://github.com/acme/web/pull/318' }, agent: '' })
  ask(w)
  w.snapshot.proposals = [a.summary, b.summary]
  chat(w, 'a-login', 'Fixed: the session cookie had the wrong path.', '')
  chat(w, 'a-docs', 'I am dropping the commit you left out, then I will ask again.', '')
  w.snapshot.handed = [{ ...c.summary, id: '1797692-push-cc30', title: 'webhook-docs · Push: 3 commits', headline: { subject: 'webhook-docs', action: 'Push', detail: '3 commits', ref: '#77' }, status: 'handed', agentId: 'a-docs', isOnApprovals: false, result: { isOk: true, message: 'Approved without 1 commit(s): the session drops them, checks and asks again', at: min(2) } }]
  w.rows = [standIn('a-login', 'a-login', { standIn: 'left', title: 'Login cookie path', target: 'acme/api #229', url: 'https://github.com/acme/api/pull/229', waits: [a.summary.id] }), standIn('https://github.com/acme/web/pull/318', '', { standIn: 'gone', title: b.summary.title, target: 'acme/web #318', url: 'https://github.com/acme/web/pull/318', startedAt: min(48), waits: [b.summary.id] }), w.mon.r128, standIn('a-docs', 'a-docs', { standIn: 'handed', state: 'watching', group: 'watching', title: 'API docs for webhooks', target: 'acme/docs #77', url: 'https://github.com/acme/docs/pull/77', startedAt: min(2), waits: [], handed: ['1797692-push-cc30'] })]
  recount(w)
}
const TURNS = [
  { role: 'user', at: hour(26), text: '/dominus:ticket-work https://acme.atlassian.net/browse/ENG-412' },
  { role: 'assistant', at: hour(26), text: 'I read ENG-412. A checkout that times out at the gateway is lost today, so I will retry it with a growing wait.' },
  { role: 'tool', at: hour(26), text: 'Bash(rg -n "charge\\(" src/checkout)' },
  { role: 'tool', at: hour(25), text: 'Edit(src/checkout/retry.ts)' },
  { role: 'assistant', at: hour(25), text: 'The retry is in place and the checkout tests pass. I committed it and proposed the PR.' },
  { role: 'user', at: hour(24), text: 'Looks good, thanks.' },
  { role: 'assistant', at: hour(24), text: 'PR #231 is open. A monitor watches it from here.' },
]

export default {
  id: 'monitors', name: 'Monitors: running', prefix: 'Mon', hash: M231, world,
  sections: [
    {
      id: 'list', title: 'What is running', about: 'Every monitor and the work it belongs to. A pull request groups its ticket, its agents and its monitor, and the one you pick opens on the right.',
      code: ['screens/monitors.tsx', 'screens/running.tsx', 'screens/running-model.ts', 'screens/monitorpanes.tsx'],
      boards: [
        { id: 'Running', title: 'Running, with a PR monitor open', when: 'Several monitors are running and one pull request has approvals waiting.' },
        { id: 'Worker', title: 'The worker of a pull request', when: 'You pick Worker under a pull request, and it waits for a permission.', hash: at('agent:a-checkout') },
        { id: 'Reviewer', title: 'The reviewer, with a long last message', when: 'You pick Reviewer under a pull request while it works.', hash: at('agent:a-rev-231') },
        { id: 'Members', title: 'Every state a row can have', when: 'One pull request has an ended author, a stopped worker, an idle reviewer, a finished tester and a stale monitor, and a pipeline monitor needs you.', crop: LIST, pad: 12, world: others },
        { id: 'Worker-Waits', title: 'An agent with something waiting', when: 'The worker proposed a Jira comment, which is listed above its last message.', hash: at('agent:a-checkout'), crop: 'aside[aria-label="Selected agent"]', pad: 12, world: w => { const a = ASK.reply231(), b = ASK.push231(), c = jiraAsk(); ask(w, a, b, c); w.mon.r231.waits = w.mon.r231.waits.filter(x => x !== c.summary.id); w.rows.unshift(standIn('a-checkout', 'a-checkout', { standIn: 'left', title: 'Retry failed checkouts', target: 'ENG-412', url: 'https://acme.atlassian.net/browse/ENG-412', forge: null, waits: [c.summary.id] })) } },
        { id: 'Author-Ended', title: 'An author whose session ended', when: 'The session that opened the pull request is closed, so its transcript shows instead of a chat.', hash: at('agent:a-old'), replies: { 'GET /v1/history/*/transcript': ok({ turns: [...TURNS].reverse(), nextCursor: null }) }, world: w => { without(w, 'a-checkout'); w.snapshot.families[0].agents.unshift({ id: 'a-old', title: 'Retry failed checkouts', role: null, part: 'author', isLive: false }) } },
        { id: 'Message-Only', title: 'Last message only', when: 'You press Last message only on an agent, so its chat folds.', hash: at('agent:a-rev-231'), crop: 'aside[aria-label="Selected agent"]', pad: 12, act: async t => { await t.button('Last message only').click() } },
        { id: 'Gone', title: 'A monitor that has gone', when: 'You follow a link to a monitor that is no longer there.', hash: at('a-mon-199:b1') },
      ],
    },
    {
      id: 'kinds', title: 'Other kinds of monitor', about: 'A monitor can also follow one pipeline, a service’s logs or anything else an agent waits for.',
      code: ['screens/running.tsx', 'screens/monitoractions.tsx'],
      boards: [
        { id: 'Pipeline', title: 'A pipeline monitor', when: 'You pick a monitor that follows one release run.', hash: at('a-mon-web:b1') },
        { id: 'Needs-You', title: 'A monitor that needs you', when: 'A pipeline monitor reported a job that waits and asked for nothing itself.', hash: at('a-mon-web:b1'), world: w => { ask(w); monOf(w, 'a-mon-web').state = 'action'; w.mon.web.state = 'action'; ask(w); chat(w, 'a-mon-web', 'The production deployment waits. I may not start it, so that one is yours.', 'deploy production is waiting') } },
        { id: 'Logs', title: 'A log monitor', when: 'You pick a monitor that follows a service’s logs.', hash: at('a-mon-logs:b1') },
        { id: 'Other', title: 'Any other monitor, gone stale', when: 'An agent waits for a file with its own command, and that command is no longer running.', hash: at('a-mon-other:b4') },
      ],
    },
    {
      id: 'checks', title: 'Pipelines inside a monitor', about: 'The pipelines a monitor has reported on, newest first. A failed job can be retried here and a waiting one can be run.',
      code: ['screens/monitor-pipelines.tsx', 'screens/monitor-pipelines-model.ts', 'screens/pipe-status.tsx'],
      boards: [
        { id: 'After-Merge', title: 'Main after the merge', when: 'The pull request merged and its monitor now follows the pipeline on main.', world: merged },
        { id: 'Production-Question', title: 'Run on production?', when: 'You press Run on a deployment to production.', crop: '.pipe-rows', pad: 12, world: merged, act: async t => { await t.page.locator('.pipe-rows').getByRole('button', { name: 'Run' }).click() } },
        { id: 'Checks-Failed', title: 'A failed job you can retry', when: 'The integration job failed on the newest commit.', crop: '.pipe-rows', pad: 12, world: w => brokenRun(w) },
        { id: 'Checks-Scheduled', title: 'A retry that waits for the run to end', when: 'You retried a GitHub job while the rest of its run was still going.', crop: '.pipe-rows', pad: 12, world: w => brokenRun(w, '1797720-retry-11aa') },
      ],
    },
    {
      id: 'events', title: 'Events', about: 'What the monitor reported, newest first. Checks of one commit fold into one line.',
      code: ['screens/events.tsx', 'screens/event-history.ts', 'split.tsx'],
      boards: [
        { id: 'Events-Only', title: 'Events only', when: 'You press Events only, so the chat folds to one line. Older events wait behind Show 10 more and Show all.', world: allEvents(false), act: onlyEvents },
        { id: 'Checks-Open', title: 'Folded checks, opened', when: 'You open the line that sums up the checks of a commit.', crop: EVENTS, pad: 12, act: async t => { await onlyEvents(t); await t.page.locator('.split-rows button[aria-expanded]').first().click() } },
        { id: 'Show-All', title: 'Every event, across two runs', when: 'You press Show 10 more, and a divider shows where the monitor restarted.', crop: EVENTS, pad: 12, act: async t => { await onlyEvents(t); await t.button(/^Show \d+ more/).click() } },
        { id: 'Every-Kind', title: 'Every kind of event', when: 'A pull request monitor has been through a long day and you press Show all.', crop: EVENTS, pad: 12, size: [1440, 1400], world: allEvents(true), act: async t => { await onlyEvents(t); await t.button('Show all').click() } },
        { id: 'Pipeline-Kinds', title: 'Events only a pipeline monitor sends', when: 'A pipeline monitor was started four times and ended in a different way each time.', hash: at('a-mon-web:b1'), crop: EVENTS, pad: 12, world: pipeEvents, act: async t => { await onlyEvents(t); await t.button(/^Show \d+ more/).click() } },
        { id: 'Closed', title: 'Closed without a merge', when: 'The pull request was closed, so its monitor ended.', world: w => { const m = monOf(w, 'a-mon-231'); history(w, 'a-mon-231', [m.history[0], { ...m.history[1], ended: { reason: `Monitor "${NAME}" stream ended`, at: min(3) }, events: [...m.history[1].events, ev('closed', URL231, min(3))] }]); Object.assign(m, { state: 'ended', ended: m.history[1].ended }); w.snapshot.families[0].state = 'closed'; w.prs = w.prs.filter(p => p.number !== 231); w.pipes = w.pipes.filter(p => p.id !== 9188); ask(w); Object.assign(w.mon.r231, { state: 'ended', group: 'ended', ended: m.ended }); agentOf(w, 'a-mon-231').monitor = false; recount(w); chat(w, 'a-mon-231', 'The PR was closed without a merge. The watch has ended.', 'closed') } },
        { id: 'Events-None', title: 'No events yet', when: 'A monitor has just started and has reported nothing.', crop: PANE, pad: 12, world: w => { history(w, 'a-mon-231', [runOf('b2', min(1), [])]); const r = w.mon.r231; r.startedAt = min(1); r.lastEvent = null; ask(w); chat(w, 'a-mon-231', 'The watch has started. I will tell you when the first check ends.', '') } },
      ],
    },
    {
      id: 'chat', title: 'The chat below the events', about: 'The monitor’s own session. Drag the grip to share the space, or fold either half.',
      code: ['split.tsx', 'split-model.ts', 'screens/logs/chat.tsx'],
      boards: [
        { id: 'Chat-Only', title: 'Chat only', when: 'You press Chat only, so the events fold to their newest line.', act: async t => { await t.button('Chat only').click() } },
        { id: 'Split-Dragged', title: 'The grip, dragged up', when: 'You drag the grip between the events and the chat.', hover: true, act: async t => { const b = await t.page.locator('.split-grip').boundingBox(); await t.page.mouse.move(b.x + b.width / 2, b.y + 7); await t.page.mouse.down(); await t.page.mouse.move(b.x + b.width / 2, b.y - 73, { steps: 4 }); await t.page.mouse.up() } },
        { id: 'Chat-Stopped', title: 'A stopped session', when: 'The monitor’s session was stopped, so it can be restarted here.', clip: '.split-pane.bottom', world: w => { Object.assign(agentOf(w, 'a-mon-231'), { isStopped: true, state: 'idle', pid: 0 }); ask(w) } },
        { id: 'Chat-Elsewhere', title: 'Open in another window', when: 'The same chat is already on screen in a window of its own.', crop: '.split-pane.bottom', pad: 12, world: w => { w.win.holders = [{ agentId: 'a-mon-231', win: 2, isShown: true }]; w.win.list = [{ id: 1, address: null }, { id: 2, address: { kind: 'agent', id: 'a-mon-231' } }] } },
        { id: 'Chat-Failed', title: 'The chat could not open', when: 'The session runs in a terminal that Dominus cannot attach to.', crop: '.split-pane.bottom', pad: 12, replies: { 'GET /v1/agents/*/terminal': fail(409, "Watch acme/api #231 runs outside the layout, so there’s nowhere to take you") } },
      ],
    },
    {
      id: 'approvals', title: 'Approvals inside a monitor', about: 'What a monitor asks for is listed under it. Quick ones can be answered from the list, and a push opens its changes first.',
      code: ['screens/monitor-approvals.tsx', 'screens/monitor-approvals-model.ts', 'screens/approvals.tsx'],
      boards: [
        { id: 'Ask-Reply', title: 'A reply, opened from the list', when: 'You open a reply that the monitor wrote to a reviewer.', hash: at('approval:1797710-reply-5f2a') },
        { id: 'Ask-Push', title: 'A push, with its changes', when: 'You press Review on a push.', hash: at('approval:1797711-push-81bc'), replies: DIFFS },
        { id: 'Ask-Deploy', title: 'A deployment', when: 'A pipeline monitor asks to start the production deployment.', hash: at('approval:1797716-deploy-9d44') },
        { id: 'Ask-Retry', title: 'A retry', when: 'A monitor thinks the job failed by chance and asks to run it again.', hash: at('approval:1797712-retry-c03d'), ...PANEL, world: w => ask(w, 'retry231') },
        { id: 'Ask-Manual', title: 'A manual job', when: 'A GitLab job waits for someone to start it.', hash: at('approval:1797717-manual-31ce'), ...PANEL, world: w => ask(w, 'manual128') },
        { id: 'Ask-Move', title: 'Moving local commits', when: 'Someone pushed to the branch while the monitor was fixing it.', hash: at('approval:1797713-move-77aa'), ...PANEL, world: w => ask(w, 'move231') },
        { id: 'Ask-Follow', title: 'Keep watching after the merge', when: 'The pull request merged and the monitor asks to follow main.', hash: at('approval:1797714-follow-2b9e'), ...PANEL, world: w => { ask(w, 'follow231'); w.mon.r231.lastEvent = ev('after', `waiting for the user in Approvals: watch main for ${SHA.m1.slice(0, 8)} until it finishes?`, min(2)); chat(w, 'a-mon-231', '#231 merged. Should I keep watching main?', 'merged') } },
        { id: 'Ask-Notice', title: 'A notice', when: 'A check failed for a reason that no commit can fix.', hash: at('approval:1797715-notice-60f1'), ...PANEL, world: w => ask(w, 'notice231') },
        { id: 'Ask-Kinds', title: 'Every kind of approval in the list', when: 'Two monitors have asked for a reply, a push, a retry, a move, a watch after the merge, a notice and a manual job.', clip: LIST, world: w => ask(w, 'reply231', 'push231', 'retry231', 'move231', 'follow231', 'notice231', 'manual128') },
        { id: 'Approving', title: 'Approving from the list', when: 'You tick a reply and it is being posted.', clip: LIST, replies: { 'POST /v1/proposals/*/approve': PENDING }, act: async t => { await t.button(/^Post: /).click() } },
        { id: 'Ask-Running', title: 'Approved somewhere else', when: 'The reply was approved in another window and is running.', crop: LIST, pad: 12, world: w => { w.snapshot.proposals.find(p => p.kind === 'reply').isRunning = true } },
        { id: 'Approved', title: 'Posted: toast', when: 'The reply was posted and the next approval opens by itself.', hash: at('approval:1797710-reply-5f2a'), replies: DIFFS, act: async t => { t.reply('POST /v1/proposals/*/approve', () => { settle(t.w, '1797710-reply-5f2a'); return ok({ isOk: true, message: 'Posted the reply to @amy' }) }); await t.button(/^Post: /).click(); await t.snapshot(); await t.settle(300) } },
        { id: 'Refused', title: 'Refused: toast and a red row', when: 'GitHub turned the reply down, so it can be tried again or dismissed.', act: async t => { t.reply('POST /v1/proposals/*/approve', () => { const p = t.w.snapshot.proposals.find(x => x.kind === 'reply'); Object.assign(p, { status: 'failed', canAlways: false, result: { isOk: false, message: 'gh: Resource not accessible by personal access token (HTTP 403)', at: min(0) } }); return ok({ isOk: false, message: 'gh: Resource not accessible by personal access token (HTTP 403)' }) }); await t.button(/^Post: /).click(); await t.snapshot(); await t.settle(300) } },
        { id: 'Ask-Failed', title: 'A refused reply, opened', when: 'You open the red row to read why it failed.', hash: at('approval:1797710-reply-5f2a'), ...PANEL, world: failReply },
        { id: 'Dismissed', title: 'Dismissed: toast', when: 'You press the cross on a red row.', ...TOAST, world: failReply, replies: { 'DELETE /v1/proposals/*': said(true, 'Dismissed') }, act: async t => { await t.button(/^Dismiss: /).click() } },
        { id: 'Rejected', title: 'Rejected: toast', when: 'You press the cross on a reply.', ...TOAST, replies: { 'POST /v1/proposals/*/reject': said(true, 'Rejected') }, act: async t => { await t.button(/^Reject: Reply/).click() } },
        { id: 'Already-Settled', title: 'Already answered: toast', when: 'You approve a reply that was posted from another window a moment ago.', ...TOAST, replies: { 'POST /v1/proposals/*/approve': fail(409, 'Already settled: done.') }, act: async t => { await t.button(/^Post: /).click() } },
        { id: 'Settled', title: 'An approval that was settled', when: 'You follow a link to an approval that someone already answered.', hash: at('approval:1797701-push-0000') },
        { id: 'Handed', title: 'Handed back to the session', when: 'You approved a push without one of its commits, so the session drops it and asks again.', world: w => { const x = ASK.push231(); ask(w, 'reply231'); w.mon.r231.handed = [x.summary.id]; w.snapshot.handed = [{ ...x.summary, status: 'handed', isOnApprovals: false, result: { isOk: true, message: 'Approved without 1 commit(s): the session drops them, checks and asks again', at: min(1) } }] } },
        {
          id: 'Stand-Ins', title: 'Approvals whose monitor is gone', when: 'A session without a monitor, a closed session and a session doing what you approved each keep a row.', hash: at('gone:https://github.com/acme/web/pull/318'),
          world: standIns,
        },
        { id: 'Stand-In-Left', title: 'A session with no monitor', when: 'The session still runs but its monitor is gone, so there is nothing to stop.', hash: at('left:a-login'), crop: PANE, pad: 12, world: standIns },
        { id: 'Stand-In-Handed', title: 'A session doing what you approved', when: 'The approval went back to a session that has no monitor.', hash: at('left:a-docs'), crop: PANE, pad: 12, world: standIns },
      ],
    },
    {
      id: 'stop', title: 'Stop a monitor', about: 'Stopping ends the watch and leaves its session running. You can stop one here or from the Monitors group in Sessions.',
      code: ['screens/monitoractions.tsx', 'screens/moreactions.tsx', 'screens/monitorgroup.tsx', 'api.ts'],
      boards: [
        { id: 'Stop-Question', title: 'Stop this monitor?', when: 'You choose Stop monitor.', act: t => stop(t) },
        { id: 'More-Menu', title: 'The More actions menu', when: 'You press the three dots on a monitor whose session works on a ticket.', crop: '.more-menu', pad: 60, replies: { 'GET /v1/tickets': ok({ sessions: { 'a-mon-231': { key: 'ENG-412', url: 'https://acme.atlassian.net/browse/ENG-412' } }, opened: {} }) }, act: async t => { await t.page.locator(PANE).getByRole('button', { name: 'More actions' }).click() } },
        { id: 'Stopped', title: 'Stopped: toast', when: 'The monitor ended and its row left the list.', act: async t => { t.reply('POST /v1/monitors/*/stop', () => { t.w.rows = t.w.rows.filter(r => r.agentId !== 'a-mon-231'); Object.assign(agentOf(t.w, 'a-mon-231'), { monitors: [], monitor: false }); t.w.snapshot.proposals = t.w.snapshot.proposals.filter(p => p.agentId !== 'a-mon-231'); recount(t.w); return ok({ isOk: true, message: `Stopped ${NAME}; Watch acme/api #231 keeps running` }) }); await stop(t, true); await t.snapshot(); await t.settle(300) } },
        { id: 'Stop-Failed', title: 'Stop refused: toast', when: 'The system did not let Dominus end the process.', replies: { 'POST /v1/monitors/*/stop': ok({ isOk: false, message: `Couldn’t stop ${NAME}: EPERM` }) }, act: t => stop(t, true) },
        { id: 'Stop-No-Process', title: 'No process to stop: toast', when: 'The process of the monitor had already gone.', ...TOAST, replies: { 'POST /v1/monitors/*/stop': said(false, `Couldn’t find the process for ${NAME}; it may have just ended`) }, act: t => stop(t, true) },
        { id: 'Stop-Ended', title: 'Already ended: toast', when: 'The monitor ended while the question was open.', ...TOAST, replies: { 'POST /v1/monitors/*/stop': said(false, `${NAME} has already ended`) }, act: t => stop(t, true) },
        { id: 'Stop-Gone', title: 'No longer there: toast', when: 'The session closed while the question was open.', ...TOAST, replies: { 'POST /v1/monitors/*/stop': fail(404, "That monitor isn’t running any more.") }, act: t => stop(t, true) },
      ],
    },
    {
      id: 'states', title: 'Ended, empty, loading and failed', about: 'What the Running tab shows when there is little or nothing to watch.',
      code: ['screens/running.tsx', 'screens/monitors.tsx', 'app.css'],
      boards: [
        { id: 'Ended', title: 'An ended monitor, nothing else running', when: 'The last monitor has finished and you still have it open.', hash: at('a-mon-web:b1'), world: w => { const m = monOf(w, 'a-mon-web'); const last = ev('pipeline', `passed "Release" on v2.14.0 at ${SHA.m1.slice(0, 8)} in 29m ${RUN_WEB} | build ✓ · test ✓ · deploy staging ✓ · deploy production ✓`, min(2)); m.history[0].events.push(last); m.history[0].ended = { reason: 'Monitor "acme/web release run" stream ended', at: min(2) }; Object.assign(m, { event: last, state: 'ended', ended: m.history[0].ended }); Object.assign(w.mon.web, { state: 'ended', group: 'ended', ended: m.ended, lastEvent: last }); rows(w, ['web']); ask(w); Object.assign(w.pipes.find(p => p.id === 9182), { state: 'passed', gates: [], tally: T({ passed: 4 }) }); chat(w, 'a-mon-web', 'The release finished. Production runs v2.14.0.', 'the pipeline passed'); Object.assign(agentOf(w, 'a-mon-web'), { monitor: false }); recount(w) } },
        { id: 'Empty', title: 'No monitors running', when: 'Nothing is being watched.', hash: go({ screen: 'monitors' }), world: w => { ask(w); rows(w, []); without(w, 'a-mon-231', 'a-mon-web', 'a-mon-128', 'a-mon-logs'); Object.assign(agentOf(w, 'a-infra'), { monitors: [], monitor: false }); recount(w) } },
        { id: 'Loading', title: 'Before the list is read', when: 'The screen has just opened and dominusd has not answered.', hash: go({ screen: 'monitors' }), replies: { 'GET /v1/monitors': PENDING, 'GET /v1/prs': PENDING, 'GET /v1/pipelines': PENDING } },
        { id: 'Failed', title: 'The list could not be read', when: 'dominusd answered with an error.', hash: go({ screen: 'monitors' }), replies: { 'GET /v1/monitors': fail(500, 'the approvals folder can’t be read') } },
        { id: 'Narrow', title: 'The smallest window', when: 'The window is 960 wide, so the list and the pane share less room.', size: [960, 600] },
        { id: 'Narrow-Window', title: 'In a narrow window of its own', when: 'Monitors was popped out and its window is 760 wide.', size: [760, 700], hash: 'pop/page/monitors' },
      ],
    },
    {
      id: 'sessions', title: 'Monitors in Sessions', about: 'The last group in the Sessions list. It starts folded, and each row opens the session that runs the monitor.',
      code: ['screens/monitorgroup.tsx', 'sidegroup.tsx'], hash: go({ screen: 'session', agentId: 'a-mon-231' }),
      boards: [
        { id: 'Group', title: 'The Monitors group, open', when: 'You open the Monitors group under Idle.', act: async t => { await t.page.locator('[data-group=monitors] .side-group-head').click(); await t.page.locator('[data-group=monitors] [data-monitor]').last().scrollIntoViewIfNeeded() } },
        { id: 'Group-Folded', title: 'The group, folded', when: 'You open Sessions. The group is folded again after every restart.', clip: '[data-group=monitors]', act: async t => { await t.page.locator('[data-group=monitors]').scrollIntoViewIfNeeded() } },
        { id: 'Group-More', title: 'More monitors than the limit', when: 'Settings limits each group to three rows.', clip: '[data-group=monitors]', world: w => { w.setting('hub.limitGroups', true); w.setting('hub.groupMax', 3) }, act: async t => { await t.page.locator('[data-group=monitors] .side-group-head').click() } },
        { id: 'Group-Hover', title: 'A row under the pointer', when: 'You point at a monitor to open it in Monitors or stop it.', clip: '[data-group=monitors]', hover: true, act: async t => { await t.page.locator('[data-group=monitors] .side-group-head').click(); await t.page.locator('[data-group=monitors] [data-monitor="a-mon-128:b1"]').hover() } },
      ],
    },
  ],
}

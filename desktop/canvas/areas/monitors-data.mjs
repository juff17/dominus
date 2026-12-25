import { ok, min, hour, HOME, agent, agents, counts, hosts, prs, monitorRow, sample } from '../world.mjs'

export const URL231 = 'https://github.com/acme/api/pull/231'
export const URL128 = 'https://gitlab.acme.dev/platform/billing/-/merge_requests/128'
export const RUN_WEB = 'https://github.com/acme/web/actions/runs/9182'
const S1 = '4be1f0a27c93d5e8'
const S2 = '9c3d71e2ab40f6d1'
const M1 = 'c7a90b315e2d48f6'
export const SHA = { s1: S1, s2: S2, m1: M1, main: '5b82e0d94f1a36c7' }
const s8 = s => s.slice(0, 8)

export const ev = (tag, text, at) => ({ line: `[${tag}] ${text}`, tag, at })
export const runOf = (task, startedAt, events, ended = null) => ({ task, startedAt, ended, events })

const P = (...x) => x.join(' · ')
export const attached = `attached ${URL231} "Retry failed checkouts with backoff", branch ENG-412-retry-checkouts -> main, head ${S1}, remote origin, 1 open comment(s), polling every 60s`
export const run1 = () => runOf('b1', hour(3), [
  ev('watch', attached, hour(3)),
  ev('stage', `lint passed for ${s8(S1)} | ${P('lint ✓', 'types ⏳', 'unit', 'e2e')}`, min(174)),
  ev('stage', `types passed for ${s8(S1)} | ${P('lint ✓', 'types ✓', 'unit ⏳', 'e2e')}`, min(172)),
  ev('stage', `unit failed for ${s8(S1)} | ${P('lint ✓', 'types ✓', 'unit ✗ (1 of 2)', 'e2e ⏳')}`, min(166)),
  ev('failed', `unit (stage unit) id=4471 https://github.com/acme/api/actions/runs/9170/job/4471 | ${P('lint ✓', 'types ✓', 'unit ✗', 'e2e ⏳')}`, min(166)),
  ev('pipeline', `failed for ${s8(S1)} in 14m, 1 of 4 checks failed: unit | ${P('lint ✓', 'types ✓', 'unit ✗', 'e2e ✓')}`, min(160)),
  ev('approval', 'retry 1797709-retry-a1 (ENG-412 · Retry job: unit) approved: Retried unit', min(150)),
  ev('pipeline', `passed for ${s8(S1)} in 6m, 0 of 4 checks failed | ${P('lint ✓', 'types ✓', 'unit ✓', 'e2e ✓')}`, min(143)),
], { reason: 'restarted', at: min(70) })
export const run2 = () => runOf('b2', min(69), [
  ev('watch', `resumed ${URL231} "Retry failed checkouts with backoff", branch ENG-412-retry-checkouts -> main, head ${S1}, remote origin, 1 open comment(s), polling every 60s`, min(69)),
  ev('comment', '@amy on src/checkout/retry.ts:41: "Should this give up after the third try? A dead card would be charged late." id=88121 https://github.com/acme/api/pull/231#discussion_r88121', min(58)),
  ev('review', '@amy CHANGES_REQUESTED https://github.com/acme/api/pull/231#pullrequestreview-5512', min(57)),
  ev('behind', 'ENG-412-retry-checkouts is 3 commit(s) behind main', min(41)),
  ev('push', `head moved to ${s8(S2)}`, min(22)),
  ev('stage', `lint passed for ${s8(S2)} | ${P('lint ✓', 'types ⏳', 'unit', 'integration', 'e2e')}`, min(20)),
  ev('stage', `types passed for ${s8(S2)} | ${P('lint ✓', 'types ✓', 'unit ⏳', 'integration ⏳', 'e2e')}`, min(17)),
  ev('stage', `unit passed for ${s8(S2)} | ${P('lint ✓', 'types ✓', 'unit ✓', 'integration ⏳', 'e2e')}`, min(6)),
])

const TERM = {}
export const term = (id, text) => { TERM[id] = text }
const B = '\x1b[1m', D = '\x1b[2m', O = '\x1b[0m', C = '\x1b[36m', G = '\x1b[32m'
const PROMPT = `\n${D}────────────────────────────────────────────────────────${O}\n> \n${D}────────────────────────────────────────────────────────${O}\n${D}  ? for shortcuts${O}`
term('a-mon-231', `${B}Claude Code${O} ${D}Sonnet 5.5${O}\n\n${G}●${O} Monitor event: unit passed for ${s8(S2)}\n\n${C}●${O} Unit is green on the new head. Integration is still running.\n\n  I answered @amy's question about the third try. The reply\n  and the push wait for you in Approvals.\n${PROMPT}`)
term('a-checkout', `${B}Claude Code${O} ${D}Opus 5.5${O}\n\n${C}●${O} The retry is in place. I need to run the checkout tests\n  before I commit.\n\n${B} Bash command${O}\n\n   npm test -- checkout\n   ${D}Run the checkout tests${O}\n\n Do you want to proceed?\n ${C}❯ 1. Yes${O}\n   2. Yes, and don't ask again for npm test\n   3. No, and tell Claude what to do differently\n`)
term('a-rev-231', `${B}Claude Code${O} ${D}Opus 5.5${O}\n\n${G}●${O} Bash(git diff origin/main...HEAD)\n  ${D}⎿  6 files changed, 148 insertions(+), 22 deletions(-)${O}\n\n${G}●${O} Read(src/checkout/retry.ts)\n  ${D}⎿  Read 96 lines${O}\n\n${C}✻ Checking the backoff against the payment timeout…${O}\n${PROMPT}`)
term('a-mon-web', `${B}Claude Code${O} ${D}Haiku 5.5${O}\n\n${G}●${O} Monitor event: deploy production is waiting\n\n${C}●${O} The release run passed its tests. The production deployment\n  waits for you, so I asked for it in Approvals.\n${PROMPT}`)
term('a-mon-logs', `${B}Claude Code${O} ${D}Sonnet 5.5${O}\n\n${G}●${O} Monitor event: [error] checkout-worker\n\n${C}●${O} One timeout against the payment gateway, then it recovered.\n  I'll tell you if it comes back.\n${PROMPT}`)
term('a-mon-128', `${B}Claude Code${O} ${D}Sonnet 5.5${O}\n\n${C}●${O} All 9 checks passed on !128. Watching for comments.\n${PROMPT}`)
term('a-infra', `${B}Claude Code${O} ${D}Opus 5.5${O}\n\n${C}●${O} I'm waiting for the nightly export to land in the bucket.\n${PROMPT}`)

export const watcher = o => agent({ role: 'monitor', isWatcher: true, watcher: true, monitor: true, state: 'done', model: 'claude-sonnet-5-5', since: min(44), stateSince: min(6), lane: null, ...o })
export const mon = (agentId, o) => {
  const history = o.history ?? []
  const last = history.at(-1)
  return monitorRow({ task: last?.task ?? 'b1', event: last?.events.at(-1) ?? null, startedAt: last?.startedAt ?? hour(1), ended: last?.ended ?? null, ...o, key: `${agentId}:${o.task ?? last?.task ?? 'b1'}`, history })
}
export const rowOf = (a, m, o) => ({
  key: m.key, agentId: a.id, kind: 'pr', group: m.state === 'ended' ? 'ended' : m.state === 'action' || o.waits?.length ? 'needs' : 'watching', state: m.state, title: a.title, target: m.description, url: '', forge: null,
  startedAt: m.startedAt, lastEvent: m.event, ended: m.ended, waits: [], handed: [], standIn: null, ...o,
})
const part = (a, role) => ({ id: a.id, title: a.title, role: a.role, part: role, isLive: true })

export function world(w) {
  const list = agents().filter(a => a.id !== 'a-mon-231')
  const worker = list.find(a => a.id === 'a-checkout')
  const review128 = list.find(a => a.id === 'a-review')
  const rev231 = agent({ id: 'a-rev-231', title: 'review acme/api #231', repo: 'api', worktree: 'review-pr-231-eng-412-retry-checkouts', cwd: `${HOME}/api/.claude/worktrees/review-pr-231-eng-412-retry-checkouts`, role: 'reviewer', state: 'working', cmd: 'Read(src/checkout/retry.ts)', prompt: `/dominus:review ${URL231}`, since: min(12), stateSince: min(1), prs: [], last: { who: 'agent', text: 'Checking the backoff against the payment timeout.\n\nSo far I have one question: the third retry can land after the card hold expires, and then the customer is charged twice. I am reading how the hold is renewed before I draft a comment.' } })
  const m231 = mon('a-mon-231', { kind: 'pr-babysit', description: 'PR #231 pipeline, rebase state, comments', command: `dominus-watch-pr ${URL231}`, history: [run1(), run2()] })
  const a231 = watcher({ id: 'a-mon-231', title: 'Watch acme/api #231', repo: 'api', cmd: 'Integration is still running. Two approvals wait for you.', prompt: `/dominus:pr-babysit ${URL231}`, last: { who: 'agent', text: 'Unit is green on the new head. Integration is still running.' }, monitors: [m231] })
  const mWeb = mon('a-mon-web', { kind: 'pr-babysit', description: 'acme/web release run', command: `dominus-watch-pr ${RUN_WEB}`, history: [runOf('b1', min(31), [
    ev('watch', `attached ${RUN_WEB} "Release" on v2.14.0 at ${s8(M1)}, in progress, until it finishes, polling every 60s | ${P('build ⏳', 'test', 'deploy staging', 'deploy production')}`, min(31)),
    ev('stage', `build passed | ${P('build ✓', 'test ⏳', 'deploy staging', 'deploy production')}`, min(24)),
    ev('stage', `test passed | ${P('build ✓', 'test ✓', 'deploy staging ⏳', 'deploy production')}`, min(13)),
    ev('stage', `deploy staging passed | ${P('build ✓', 'test ✓', 'deploy staging ✓', 'deploy production ⏸')}`, min(9)),
    ev('manual', `deploy production is waiting for a deployment approval id=5530 ${RUN_WEB}/job/5530 | ${P('build ✓', 'test ✓', 'deploy staging ✓', 'deploy production ⏸')}`, min(9)),
  ])] })
  const aWeb = watcher({ id: 'a-mon-web', title: 'Watch acme/web #9182', repo: 'web', model: 'claude-haiku-5-5', cmd: 'The production deployment waits for you.', prompt: `/dominus:pr-babysit ${RUN_WEB}\nUntil: finished`, since: min(32), last: { who: 'agent', text: 'The release run passed its tests. The production deployment waits for you.' }, monitors: [mWeb] })
  const m128 = mon('a-mon-128', { kind: 'pr-babysit', description: 'MR !128 pipeline, rebase state, comments', command: `dominus-watch-pr ${URL128}`, history: [runOf('b1', hour(5), [
    ev('watch', `attached ${URL128} "Round invoices once, at the end", branch ENG-398-invoice-rounding -> main, head 71d0c4ee92ab, remote origin, 0 open comment(s), polling every 60s`, hour(5)),
    ev('pipeline', `passed for 71d0c4ee in 11m, 0 of 9 checks failed | ${P('build ✓', 'lint ✓', 'test ✓', 'package ✓')}`, hour(4)),
  ])] })
  const a128 = watcher({ id: 'a-mon-128', title: 'Watch platform/billing !128', repo: 'billing', cmd: 'All 9 checks passed. Watching for comments.', prompt: `/dominus:pr-babysit ${URL128}`, since: hour(5), last: { who: 'agent', text: 'All 9 checks passed on !128. Watching for comments.' }, monitors: [m128] })
  const mLogs = mon('a-mon-logs', { kind: 'log-watcher', description: 'checkout-worker on staging, errors and restarts', command: 'dominus-watch-logs kubernetes staging checkout-worker', history: [runOf('b1', hour(2), [
    ev('watch', 'attached to staging/checkout/checkout-worker (since 13:04:02)', hour(2)),
    ev('status', 'pod added: checkout-worker-6d9f7-x2k4p (Running)', min(96)),
    ev('status', 'pod gone: checkout-worker-5c8b4-qq7zn', min(95)),
    ev('crash', 'checkout-worker-6d9f7-x2k4p: restarted (1 total)', min(47)),
    ev('error', 'checkout-worker-6d9f7-x2k4p: PaymentTimeoutError: the gateway did not answer in 10s (order 88213)', min(18)),
    ev('repeat', 'x12 in last 60s: PaymentTimeoutError: the gateway did not answer in 10s', min(17)),
    ev('watch', 'log stream ended (exit 1), reconnecting', min(12)),
    ev('watch', 'log stream back for staging/checkout/checkout-worker', min(11)),
  ])] })
  const aLogs = watcher({ id: 'a-mon-logs', title: 'Watch logs on staging', repo: 'api', role: 'monitor', cmd: 'One timeout against the payment gateway, then it recovered.', prompt: '/dominus:log-watcher watch\nEnvironment: staging\nSource: kubernetes', since: hour(2), last: { who: 'agent', text: "One timeout against the payment gateway, then it recovered. I'll tell you if it comes back." }, monitors: [mLogs] })
  const mOther = mon('a-mon-other', { task: 'b4', kind: 'aws', description: 'nightly export lands in the bucket', command: 'aws s3 ls s3://acme-exports/nightly/', state: 'stale', history: [runOf('b4', hour(7), [])], startedAt: hour(7), event: null })
  const infra = list.find(a => a.id === 'a-infra')
  Object.assign(infra, { monitor: true, monitors: [mOther] })
  list.push(rev231, a231, aWeb, a128, aLogs)
  const families = [
    { key: URL231, url: URL231, forge: 'gh', repo: 'acme/api', ref: '#231', title: 'Retry failed checkouts with backoff', state: 'open', ticket: 'ENG-412', agents: [part(worker, 'author'), part(rev231, 'reviewer'), part(a231, 'watcher')] },
    { key: URL128, url: URL128, forge: 'gl', repo: 'platform/billing', ref: '!128', title: 'Round invoices once, at the end', state: 'open', ticket: 'ENG-398', agents: [part(review128, 'reviewer'), part(a128, 'watcher')] },
  ]
  w.snapshot.agents = list
  w.snapshot.families = families
  w.mon = {
    r231: rowOf(a231, m231, { target: 'acme/api #231', url: URL231, forge: 'gh' }),
    web: rowOf(aWeb, mWeb, { kind: 'pipe', target: 'acme/web #9182', url: RUN_WEB, forge: 'gh' }),
    r128: rowOf(a128, m128, { target: 'platform/billing !128', url: URL128, forge: 'gl' }),
    logs: rowOf(aLogs, mLogs, { kind: 'logs' }),
    other: rowOf(infra, mOther, { kind: 'other' }),
  }
  w.prs = prs()
  Object.assign(w.prs[0], { monitorKey: m231.key, pipeline: { state: 'running', job: '', done: 3, total: 5, tally: T({ passed: 3, running: 1, waiting: 1, job: 'integration' }) }, reviews: { approvedBy: [], required: 0, changes: true, waiting: true, threads: 1, reviewers: ['amy'] } })
  w.prs[2].monitorKey = m128.key
  w.pipes = somePipes()
  w.details = {}
  rows(w, ['r231', 'web', 'r128', 'logs', 'other'])
  ask(w, 'reply231', 'push231', 'deployWeb')
  w.replies['GET /v1/monitors'] = () => ok({ monitors: w.rows })
  w.replies['GET /v1/prs'] = () => ok({ ...sample('prs'), hosts: w.hosts ?? hosts(), counts: { mine: w.prs.filter(p => p.mine).length, reviewer: w.prs.filter(p => p.review).length }, isRefreshing: !!w.isRefreshing, prs: w.prs })
  w.replies['GET /v1/pipelines'] = () => ok({ hosts: w.hosts ?? hosts(), isRefreshing: !!w.isRefreshing, dismissed: [], waiting: w.pipes.filter(p => !p.isAged).flatMap(p => p.gates).length, pipelines: w.pipes })
  w.replies['GET /v1/tickets'] = ok({ ...sample('tickets'), sessions: {}, opened: {} })
  w.replies['GET /v1/agents/*/terminal'] = ({ path }) => ok({ argv: ['claude', 'attach', decodeURIComponent(path.split('/')[3])], cwd: HOME })
  w.replies['GET /v1/proposals/*'] = ({ path }) => ok(w.details[decodeURIComponent(path.split('/')[3])])
  w.said = {}
  w.pty = ({ argv }) => w.said[argv[2]] ?? TERM[argv[2]] ?? TERM['a-mon-231']
  recount(w)
}
export const chat = (w, id, cmd, heard) => {
  const a = agentOf(w, id)
  a.cmd = cmd
  a.last = { who: 'agent', text: cmd }
  w.said[id] = `${B}Claude Code${O} ${D}${/haiku/.test(a.model) ? 'Haiku' : /opus/.test(a.model) ? 'Opus' : 'Sonnet'} 5.5${O}\n\n${heard ? `${G}●${O} Monitor event: ${heard}\n\n` : ''}${C}●${O} ${cmd}\n${PROMPT}`
}
export const recount = w => { w.snapshot.counts = counts(w.snapshot.agents, { proposals: w.snapshot.proposals.filter(p => p.isOnApprovals).length }) }
export const rows = (w, keys) => { w.rows = keys.map(k => (typeof k === 'string' ? w.mon[k] : k)) }
export const agentOf = (w, id) => w.snapshot.agents.find(a => a.id === id)
export const monOf = (w, id) => agentOf(w, id).monitors[0]
export const without = (w, ...ids) => { w.snapshot.agents = w.snapshot.agents.filter(a => !ids.includes(a.id)); for (const f of w.snapshot.families) f.agents = f.agents.filter(a => !ids.includes(a.id)); recount(w) }

export const T = o => ({ passed: 0, failed: 0, running: 0, manual: 0, waiting: 0, canceled: 0, job: '', ...o })

const pr231 = { key: 'github.com/acme/api/231', url: URL231, host: 'github.com', project: 'acme/api', number: 231, forge: 'github', repo: 'api', ref: '#231' }
const runWeb = { key: 'github.com/acme/web/pipelines/9182', url: RUN_WEB, host: 'github.com', project: 'acme/web', number: 9182, forge: 'github', repo: 'web', ref: 'run #9182', isPipeline: true }
const work231 = { repo: 'api', forge: 'github', mr: { ref: '#231', title: 'Retry failed checkouts with backoff', url: URL231 }, ticket: 'ENG-412', branch: 'ENG-412-retry-checkouts', base: '', worktree: '', agent: 'Watch acme/api #231' }
const workWeb = { repo: 'web', forge: 'github', mr: null, ticket: '', branch: '', base: '', worktree: '', agent: 'Watch acme/web #9182' }
const full = { pr: null, body: null, briefing: null, thread: null, comment: null, context: null, alwaysPlaces: [], push: null, open: null, job: null, notice: null, onto: null, images: [] }
const p = (id, kind, at, headline, o = {}) => {
  const { detail: more = {}, row = 'r231', ...rest } = o
  const isWeb = row === 'web'
  return {
    row,
    summary: { id, kind, status: 'pending', at, title: `${headline.subject} · ${headline.action}${headline.detail ? `: ${headline.detail}` : ''}`, headline, preview: '', agentId: isWeb ? 'a-mon-web' : 'a-mon-231', isRunning: false, isEditable: false, isOnApprovals: kind !== 'manual' && kind !== 'deploy', canAlways: kind !== 'deploy' && kind !== 'notice', result: null, work: isWeb ? workWeb : work231, ...rest },
    detail: { ...full, pr: isWeb ? runWeb : pr231, ...more },
  }
}
const h = (action, detail = '', subject = 'ENG-412', ref = '#231') => ({ subject, action, detail, ref })
const REPLY = 'Yes, it gives up after the third try. The total wait is 14 seconds, which is inside the card hold, so a dead card is never charged late.'
const JOB = { id: '4471', name: 'integration', stage: 'test', reason: 'It timed out pulling the Postgres image, before any test ran.', url: 'https://github.com/acme/api/actions/runs/9188/job/4471', sha: S2 }
export const ASK = {
  reply231: () => p('1797710-reply-5f2a', 'reply', min(5), h('Reply', '@amy on src/checkout/retry.ts:41'), { preview: REPLY, isEditable: true, detail: { body: REPLY, briefing: 'She asked when the retry stops. The code already caps it at three, so this only needs an answer.', thread: { author: 'amy', where: 'src/checkout/retry.ts:41', body: 'Should this give up after the third try? A dead card would be charged late.', url: `${URL231}#discussion_r88121` }, alwaysPlaces: ['Answer comments'] } }),
  push231: () => p('1797711-push-81bc', 'push', min(4), h('Rebase + address review', '1 new commit, onto main (+3)'), { detail: { push: { local: 'babysit/231', branch: 'ENG-412-retry-checkouts', remote: 'origin', worktree: `${HOME}/api/.claude/worktrees/babysit-231`, lease: S2, head: 'e81a5d0c77b2', commits: [{ sha: 'a41b6c2e90d1', subject: 'Retry failed checkouts with backoff', added: 112, removed: 18 }, { sha: 'e81a5d0c77b2', subject: 'Cap the retry at three tries', added: 9, removed: 2 }] }, alwaysPlaces: ['Push after a review'] } }),
  retry231: () => p('1797712-retry-c03d', 'retry', min(3), h('Retry job', 'integration'), { preview: JOB.reason, detail: { job: JOB, alwaysPlaces: ['Retry flaky jobs'] } }),
  move231: () => p('1797713-move-77aa', 'move', min(3), h('Move', '2 local commits onto 9c3d71e'), { preview: 'Amy pushed to the branch while the fix was being made, so the local commits have to move onto that head.', detail: { onto: S2, briefing: 'Amy pushed to the branch while the fix was being made, so the local commits have to move onto that head.' } }),
  follow231: () => p('1797714-follow-2b9e', 'follow', min(2), h('Watch main', 'until it finishes'), { preview: '#231 merged as c7a90b31.', canAlways: true, detail: { briefing: '#231 merged as c7a90b31. Its monitor can stay and watch the pipeline on main until it finishes. Reject to end the monitor now.', alwaysPlaces: ['After a merge'] } }),
  notice231: () => { const x = p('1797715-notice-60f1', 'notice', min(2), h('', ''), { canAlways: false, detail: { job: { name: 'integration', id: '4471', url: JOB.url, stage: 'test' }, notice: { category: 'setting', cause: 'npm ERR! ENOSPC: no space left on device, write', fix: 'Clear the Docker cache on the ci-large runners, or give them a bigger disk. Then retry the job.' } } }); Object.assign(x.summary, { title: 'integration needs a setting changed', headline: null }); return x },
  deployWeb: () => p('1797716-deploy-9d44', 'deploy', min(9), h('Deploy', 'deploy production (production)', 'web run #9182', 'run #9182'), { row: 'web', detail: { job: { id: '5530', name: 'deploy production', stage: '', reason: 'The tests and the staging deployment passed.', url: `${RUN_WEB}/job/5530` } } }),
  manual128: () => ({ ...p('1797717-manual-31ce', 'manual', min(7), h('Run job', 'e2e:browsers', 'ENG-398', '!128'), { row: 'r128', agentId: 'a-mon-128', preview: 'Nothing else is left to run before review.', work: { ...work231, repo: 'billing', forge: 'gitlab', mr: { ref: '!128', title: 'Round invoices once, at the end', url: URL128 }, ticket: 'ENG-398', branch: 'ENG-398-invoice-rounding', agent: 'Watch platform/billing !128' }, detail: { pr: { key: 'gitlab.acme.dev/platform/billing/128', url: URL128, host: 'gitlab.acme.dev', project: 'platform/billing', number: 128, forge: 'gitlab', repo: 'billing', ref: '!128' }, job: { id: '70211', name: 'e2e:browsers', stage: 'e2e', reason: 'Nothing else is left to run before review.', url: 'https://gitlab.acme.dev/platform/billing/-/jobs/70211' } } }) }),
}
export function ask(w, ...names) {
  const all = names.map(n => (typeof n === 'string' ? ASK[n]() : n))
  for (const r of Object.values(w.mon)) { r.waits = []; r.group = r.state === 'ended' ? 'ended' : r.state === 'action' ? 'needs' : 'watching' }
  w.snapshot.proposals = all.map(x => x.summary).sort((a, b) => b.at - a.at)
  for (const x of all) {
    const row = w.mon[x.row]
    row.waits.push(x.summary.id)
    if (row.state !== 'ended') row.group = 'needs'
    w.details[x.summary.id] = { ...x.summary, ...x.detail }
  }
  const rank = r => (r.group === 'needs' ? 0 : r.group === 'watching' ? 1 : 2)
  w.rows = [...w.rows].sort((a, b) => rank(a) - rank(b))
  recount(w)
}
export const settle = (w, id) => {
  w.snapshot.proposals = w.snapshot.proposals.filter(x => x.id !== id)
  for (const r of w.rows) { r.waits = r.waits.filter(x => x !== id); if (!r.waits.length && r.state === 'watching') r.group = 'watching' }
  recount(w)
}

const TEST_DIFF = `diff --git a/src/checkout/retry.test.ts b/src/checkout/retry.test.ts
index 77ad102..5c0e9b1 100644
--- a/src/checkout/retry.test.ts
+++ b/src/checkout/retry.test.ts
@@ -58,3 +58,8 @@ describe('chargeWithRetry', () => {
   it('does not retry a declined card', async () => {
     await expect(chargeWithRetry(declined)).rejects.toThrow(CardDeclined)
   })
+
+  it('gives up after the third try', async () => {
+    await expect(chargeWithRetry(timesOut)).rejects.toThrow(GatewayTimeout)
+    expect(charge).toHaveBeenCalledTimes(3)
+  })
`
const DIFF = `diff --git a/src/checkout/retry.ts b/src/checkout/retry.ts
index 3b1f0aa..e81a5d0 100644
--- a/src/checkout/retry.ts
+++ b/src/checkout/retry.ts
@@ -34,9 +34,16 @@ export async function chargeWithRetry(order: Order): Promise<Receipt> {
   let wait = FIRST_WAIT_MS
-  for (;;) {
+  for (let tries = 1; ; tries++) {
     try {
       return await charge(order)
     } catch (err) {
-      if (!isRetryable(err)) throw err
+      if (!isRetryable(err) || tries === MOST_TRIES) throw err
       await sleep(wait)
       wait *= 2
     }
`
export const DIFFS = {
  'GET /v1/proposals/*/diff': ({ query }) => ok(query.get('path') ? { from: S2, to: 'e81a5d0c77b2', files: [], diff: query.get('path').includes('test') ? TEST_DIFF : DIFF, isCut: false } : { from: S2, to: 'e81a5d0c77b2', files: [{ path: 'src/checkout/retry.ts', status: 'M', add: 2, del: 2, viewed: false }, { path: 'src/checkout/retry.test.ts', status: 'M', add: 5, del: 0, viewed: true }], diff: '', isCut: false, review: null }),
}

export const sentKey = id => `approval:${id}`

export const pipe = (project, id, o) => {
  const gl = o.forge === 'gl'
  const host = gl ? 'gitlab.acme.dev' : 'github.com'
  return { key: `${gl ? 'gl' : 'gh'}:${host}:${project}:${id}`, forge: gl ? 'gl' : 'gh', host, project, id, name: gl ? '' : 'CI', number: gl ? id : 800, url: gl ? `https://${host}/${project}/-/pipelines/${id}` : `https://${host}/${project}/actions/runs/${id}`, ref: 'main', sha: M1, trigger: gl ? 'mr' : 'pr', state: 'running', stages: [], gates: [], tally: T({}), broken: [], failed: '', at: min(10), pr: '', prRef: '', from: ['mine'], ...o }
}
export const onPr = (gl, project, number) => ({ pr: gl ? `https://gitlab.acme.dev/${project}/-/merge_requests/${number}` : `https://github.com/${project}/pull/${number}`, prRef: `${gl ? '!' : '#'}${number}` })
const job = (id, name, stage = '', o = {}) => ({ id, name, stage, isProduction: /prod/.test(name), scheduled: null, ...o })
export const gate = (p, id, kind, name, o = {}) => ({ key: `${p.key}:${kind}:${id}`, id, kind, name, stage: '', env: '', sha: p.sha, url: p.url, isProduction: /prod/.test(name), ...o })
export function somePipes() {
  const all = [
    pipe('acme/api', 9188, { number: 812, ref: 'ENG-412-retry-checkouts', sha: S2, ...onPr(false, 'acme/api', 231), tally: T({ passed: 3, running: 1, waiting: 1, job: 'integration' }), at: min(22) }),
    pipe('acme/api', 9180, { number: 809, ref: 'login-cookie-path', sha: '0f62ab91c4de7713', ...onPr(false, 'acme/api', 229), state: 'failed', tally: T({ passed: 4, failed: 1, job: 'lint' }), broken: [job('4502', 'lint')], at: hour(2) }),
    pipe('platform/billing', 70418, { forge: 'gl', ref: 'refs/merge-requests/131/head', sha: 'd5e0179bb2640c8a', ...onPr(true, 'platform/billing', 131), state: 'failed', tally: T({ passed: 6, failed: 2, waiting: 2, job: 'test:unit' }), broken: [job('70501', 'test:unit', 'test'), job('70502', 'test:integration', 'test')], at: min(38) }),
    pipe('acme/web', 9177, { number: 1204, ref: 'csv-export-stream', sha: 'b90c7714ffde2210', ...onPr(false, 'acme/web', 318), state: 'passed', tally: T({ passed: 8 }), at: min(19) }),
    pipe('acme/docs', 9166, { number: 77, ref: 'webhook-docs', sha: '4410acbe5f6d9022', ...onPr(false, 'acme/docs', 77), state: 'canceled', tally: T({ passed: 1, canceled: 2, job: 'link check' }), at: min(27) }),
    pipe('acme/web', 9191, { number: 1209, ref: 'export-progress-bar', sha: 'ee17c3b05a9410fd', ...onPr(false, 'acme/web', 322), state: 'pending', tally: T({ waiting: 5, job: 'build' }), at: min(1) }),
    pipe('platform/billing', 70390, { forge: 'gl', ref: 'refs/merge-requests/128/head', sha: '71d0c4ee92ab5f10', ...onPr(true, 'platform/billing', 128), state: 'manual', tally: T({ passed: 9, manual: 1, job: 'e2e:browsers' }), at: hour(5), from: ['review'] }),
    pipe('acme/web', 9182, { name: 'Release', number: 41, ref: 'v2.14.0', sha: M1, trigger: 'tag', state: 'manual', tally: T({ passed: 3, manual: 1, job: 'deploy production' }), at: min(31), from: ['started'] }),
    pipe('acme/api', 9195, { name: 'Nightly checks', number: 310, ref: 'main', sha: '3ac81d07be52f649', trigger: 'manual', state: 'running', tally: T({ passed: 5, failed: 1, running: 2, job: 'load test' }), broken: [job('4610', 'load test', '', { scheduled: '1797720-retry-11aa' })], at: min(14), from: ['started'] }),
  ]
  all[6].gates = [gate(all[6], '70399', 'job', 'e2e:browsers', { stage: 'e2e' })]
  all[7].gates = [gate(all[7], '71', 'deployment', 'production', { env: 'production' })]
  return all
}

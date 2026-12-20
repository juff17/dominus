import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { SAMPLES } from './paths.mjs'
const TEST_HOME = /\/[^\s"]*\/agent-hub-e2e-\w+/g
const TEST_JIRA = /http:\/\/127\.0\.0\.1:\d+/g
export const sample = name => JSON.parse(readFileSync(join(SAMPLES, `${name}.json`), 'utf8').replace(TEST_HOME, '/home/dev').replace(TEST_JIRA, 'https://acme.atlassian.net'))
export const NOW = Date.parse('2026-12-19T15:04:00-05:00')
export const min = n => NOW - n * 60_000
export const hour = n => NOW - n * 3_600_000
export const day = n => NOW - n * 86_400_000
export const HOME = '/home/dev/projects'
export const ok = body => ({ status: 200, type: 'application/json', body })
export const fail = (status, title, errors) => ({ status, type: 'application/problem+json', body: { title, ...(errors ? { errors } : {}) } })
export const PENDING = Symbol('pending')

export const ghPr = (repo, number, title) => ({ forge: 'gh', host: 'github.com', repo: `acme/${repo}`, number, url: `https://github.com/acme/${repo}/pull/${number}`, title, ref: `#${number}` })
export const glPr = (repo, number, title) => ({ forge: 'gl', host: 'gitlab.acme.dev', repo: `platform/${repo}`, number, url: `https://gitlab.acme.dev/platform/${repo}/-/merge_requests/${number}`, title, ref: `!${number}` })

export const agent = o => {
  const repo = o.repo ?? 'api'
  return {
    pid: 4242, kind: 'bg', repo, worktree: o.branch ? o.branch.replace(/^worktree-/, '') : '', branch: '', need: null, via: '', cmd: '', since: min(40), stateSince: min(5), prompt: '', ctx: 62_000,
    model: 'claude-opus-5-5', jobId: `job-${o.id}`, pane: null, monitor: false, watcher: false, draftWriter: false, role: 'new', monitors: [], isWatcher: false, isStopped: false, where: 'Background', prs: [], tickets: [],
    cwd: o.branch ? `${HOME}/${repo}/.claude/worktrees/${o.branch.replace(/^worktree-/, '')}` : `${HOME}/${repo}`,
    lane: o.isWatcher || o.isStopped ? null : o.state,
    ...o,
  }
}
export const monitorRow = o => ({ task: 'b1', kind: 'pr-babysit', command: '', state: 'watching', busy: false, event: null, startedAt: hour(1), ended: null, history: [], ...o })

export function agents() {
  return [
    agent({ id: 'a-checkout', title: 'Retry failed checkouts', repo: 'api', branch: 'ENG-412-retry-checkouts', role: 'worker', state: 'needs', need: 'permission', cmd: 'Allow Bash(npm test -- checkout)?', prompt: '/dominus:ticket-work https://acme.atlassian.net/browse/ENG-412', stateSince: min(3), since: min(52), ctx: 118_000, tickets: ['ENG-412'], prs: [ghPr('api', 231, 'Retry failed checkouts with backoff')], last: { who: 'agent', text: 'The retry is in place. I need to run the checkout tests before I commit.' }, recap: 'Adding a retry with backoff to failed checkouts. Next: run the checkout tests.' }),
    agent({ id: 'a-export', title: 'Slow CSV export', repo: 'web', branch: 'worktree-slow-csv-export', state: 'needs', need: 'question', cmd: 'Stream the file, or page it?', prompt: 'Find out why the CSV export takes 40 seconds on big accounts', stateSince: min(11), since: hour(2), ctx: 74_000, last: { who: 'agent', text: 'The export loads every row before it writes. Should I stream the file, or page it?' }, recap: 'The export reads every row into memory. Waiting for a choice between streaming and paging.' }),
    agent({ id: 'a-parser', title: 'Streaming tokenizer', repo: 'web', branch: 'worktree-streaming-tokenizer', state: 'working', cmd: 'Read(src/parse/tokenizer.ts)', prompt: 'Refactor the parser into a streaming tokenizer', stateSince: min(1), since: min(26), ctx: 41_000, last: { who: 'agent', text: 'Moving the string states into their own table.' } }),
    agent({ id: 'a-review', title: 'Review ENG-398', repo: 'billing', branch: 'ENG-398-invoice-rounding', role: 'reviewer', state: 'working', cmd: 'Bash(git diff origin/main)', prompt: '/dominus:review https://gitlab.acme.dev/platform/billing/-/merge_requests/128', stateSince: min(2), since: min(9), ctx: 55_000, tickets: ['ENG-398'], prs: [glPr('billing', 128, 'Round invoices once, at the end')], last: { who: 'agent', text: 'Checking how the totals are rounded in the PDF.' } }),
    agent({ id: 'a-login', title: 'Login cookie path', repo: 'api', branch: 'worktree-login-cookie-path', state: 'done', cmd: 'Fixed: the session cookie had the wrong path.', prompt: 'Fix the login bug on /admin', stateSince: min(14), since: hour(1), ctx: 38_000, toReview: 4, prs: [ghPr('api', 229, 'Set the session cookie path')], last: { who: 'agent', text: 'Fixed: the session cookie had the wrong path. Four files changed and the tests pass.' }, recap: 'The login bug is fixed. Next: review the four changed files.' }),
    agent({ id: 'a-docs', title: 'API docs for webhooks', repo: 'docs', branch: 'worktree-webhook-docs', state: 'done', cmd: 'The webhook page is written.', prompt: 'Write the webhook docs', stateSince: min(48), since: hour(3), ctx: 29_000, last: { who: 'agent', text: 'The webhook page is written, with one example for each event.' } }),
    agent({ id: 'a-infra', title: 'Terraform drift', repo: 'infra', branch: '', state: 'idle', cmd: '', prompt: '', stateSince: hour(5), since: hour(6), ctx: 12_000, last: { who: 'you', text: 'Wait until the freeze ends.' } }),
    agent({ id: 'a-mon-231', title: 'monitor #231', repo: 'api', role: 'monitor', isWatcher: true, watcher: true, monitor: true, state: 'done', cmd: 'Watching the pipeline.', prompt: '/dominus:pr-babysit https://github.com/acme/api/pull/231', stateSince: min(6), since: min(44), model: 'claude-sonnet-5-5', last: { who: 'agent', text: 'The pipeline is running. Nothing needs you.' }, monitors: [monitorRow({ key: 'a-mon-231:b1', description: 'PR #231 pipeline, rebase state, comments' })] }),
  ]
}
export const counts = (list, extra = {}) => {
  const n = s => list.filter(a => a.lane === s).length
  return { needs: n('needs'), working: n('working'), done: n('done'), idle: n('idle'), watching: list.filter(a => a.monitor).length, monitors: list.flatMap(a => a.monitors).length, proposals: 0, notes: 0, ...extra }
}
export const prs = () => [
  { ...ghPr('api', 231, 'Retry failed checkouts with backoff'), draft: false, author: 'dev', head: 'ENG-412-retry-checkouts', base: 'main', createdAt: hour(3), pipeline: { state: 'running', job: 'unit', done: 7, total: 12 }, reviews: { approvedBy: [], required: 1, changes: false, waiting: true, threads: 2, reviewers: ['amy'] }, branch: { state: 'ok', behind: 0 }, mine: true, review: false, asked: false, monitorKey: 'a-mon-231:b1', clone: `${HOME}/api`, autoStartWaits: null, reviewAgent: null },
  { ...ghPr('api', 229, 'Set the session cookie path'), draft: false, author: 'dev', head: 'worktree-login-cookie-path', base: 'main', createdAt: hour(9), pipeline: { state: 'failed', job: 'lint', done: 11, total: 12 }, reviews: { approvedBy: ['sam'], required: 1, changes: false, waiting: false, threads: 0, reviewers: ['sam'] }, branch: { state: 'behind', behind: 3 }, mine: true, review: false, asked: false, monitorKey: null, clone: `${HOME}/api`, autoStartWaits: null, reviewAgent: null },
  { ...glPr('billing', 128, 'Round invoices once, at the end'), draft: false, author: 'amy', head: 'ENG-398-invoice-rounding', base: 'main', createdAt: day(1), pipeline: { state: 'passed', job: '', done: 9, total: 9 }, reviews: { approvedBy: [], required: 2, changes: false, waiting: true, threads: 1, reviewers: ['dev', 'sam'] }, branch: { state: 'ok', behind: 0 }, mine: false, review: true, asked: true, monitorKey: null, clone: `${HOME}/billing`, autoStartWaits: null, reviewAgent: null },
]
export const hosts = () => [{ forge: 'gh', host: 'github.com', at: min(1), isOk: true, me: 'dev', ms: 840 }, { forge: 'gl', host: 'gitlab.acme.dev', at: min(1), isOk: true, me: 'dev', ms: 910 }]

export function base() {
  const list = agents()
  const snapshot = { at: NOW, agents: list, families: [], counts: counts(list), proposals: [], handed: [], scheduled: [], notes: [], untrusted: [], stale: '', revs: {} }
  const settings = sample('settings')
  const r = {
    'GET /v1/snapshot': () => ok(snapshot),
    'GET /v1/agents': () => ok({ agents: snapshot.agents }),
    'GET /v1/settings': ok(settings),
    'GET /v1/todos': ok({ ...sample('todos'), todos: [] }),
    'GET /v1/prs': ok({ ...sample('prs'), hosts: hosts(), counts: { mine: 2, reviewer: 1 }, prs: prs() }),
    'GET /v1/pipelines': ok({ ...sample('pipelines'), hosts: hosts() }),
    'GET /v1/monitors': ok({ monitors: [] }),
    'GET /v1/tickets/drafts': ok({ drafts: [] }),
    'GET /v1/jira': ok({ ...sample('jira'), site: 'https://acme.atlassian.net', email: 'dev@acme.dev' }),
    'GET /v1/terminal': ok(sample('terminal')),
    'GET /v1/repos': ok({ repos: ['api', 'web', 'billing', 'docs', 'infra'].map(repo => ({ repo, root: `${HOME}/${repo}` })) }),
    'GET /v1/folders': ok({ folders: ['api', 'web', 'billing', 'docs', 'infra'].map(x => ({ path: `${HOME}/${x}`, isGitRepo: true, branch: 'main' })) }),
    'GET /v1/folders/check': ({ query }) => ok({ path: query.get('path') ?? '', exists: true, isGitRepo: true, untrusted: null }),
    'GET /v1/environments': ok(sample('environments')),
    'GET /v1/automations': ok(sample('automations')),
    'GET /v1/dictation': ok(sample('dictation')),
    'GET /v1/prompts': ok(sample('prompts')),
    'GET /v1/logins': ok(sample('logins')),
    'GET /v1/history': ok({ agents: [], total: 0, helpers: 0 }),
    'GET /v1/diagrams': ok({ sessions: [] }),
    'GET /v1/hub': ok(sample('hub')),
    'GET /v1/watchers': ok({ watchers: [], reports: [], limit: 10 }),
    'GET /v1/logs/chats': ok({ chats: [] }),
    'GET /v1/logs/comments': ok({ comments: [] }),
    'GET /v1/logs/places': ok(sample('logs_places')),
    'GET /v1/approval-history': ok({ approvals: [], total: 0 }),
    'GET /v1/proposals': () => ok({ proposals: snapshot.proposals, handed: snapshot.handed, scheduled: snapshot.scheduled }),
    'GET /v1/agents/*/changes': ok({ files: [] }),
    'GET /v1/agents/*/diagrams': ok({ diagrams: [] }),
    'GET /v1/tickets': ok(sample('tickets')),
    'GET /v1/tickets/fields': ok(sample('tickets_fields')),
  }
  return {
    snapshot,
    settings,
    replies: r,
    setting(key, value) { for (const s of settings.sections) for (const row of s.rows) if (row.key === key) row.value = value },
    win: { isMaximized: false, popOut: '', list: [{ id: 1, address: null }], me: 1, holders: null },
    app: { notices: { update: null, warning: null }, releaseNotes: null, update: 0, restart: 0, clipboardImage: '' },
    open: {},
    storage: { local: {}, session: {} },
    pty: null,
    logs: null,
  }
}

export const go = route => `go/${encodeURIComponent(JSON.stringify(route))}`

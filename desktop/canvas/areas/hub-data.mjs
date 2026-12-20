import { ok, fail, NOW, min, hour, day, HOME, agent, counts, prs, ghPr, glPr, hosts, monitorRow, sample } from '../world.mjs'

const sec = n => NOW - n * 1000
export const ACME = 'https://acme.atlassian.net'
export const SERVICE = 'prod-eu/shop/checkout-api'

export const widget = (type, x, y, w, h, o = {}) => ({ id: o.id ?? type, type, ...(o.option ? { option: o.option } : {}), ...(o.span ? { span: o.span } : {}), wide: { x, y, w, h } })
export const layout = (...list) => ok({ version: 1, widgets: list.map(x => widget(...x)), isDefault: false, isUnreadable: false })
export const saves = { 'PUT /v1/hub': ({ body }) => ok({ ...body, isDefault: false, isUnreadable: false }), 'DELETE /v1/hub': { status: 204, type: '', body: null } }

const work = (repo, o = {}) => ({ repo, forge: '', mr: null, ticket: '', branch: '', base: '', worktree: '', agent: '', ...o })
const ref = p => ({ ref: p.ref, title: p.title, url: p.url })
const CHECKOUT = ghPr('api', 231, 'Retry failed checkouts with backoff')
const LOGIN = ghPr('api', 229, 'Set the session cookie path')
const ROUND = glPr('billing', 128, 'Round invoices once, at the end')

const proposal = o => ({ status: 'pending', headline: null, preview: '', agentId: null, isRunning: false, isEditable: false, isOnApprovals: true, canAlways: false, result: null, ...o })
export const proposals = () => [
  proposal({ id: '2001-push', kind: 'push', at: min(4), title: 'ENG-412 · Address review: 2 commits', headline: { subject: 'ENG-412', action: 'Address review', detail: '2 commits', ref: '#231' }, agentId: 'a-mon-231', work: work('api', { forge: 'github', mr: ref(CHECKOUT), ticket: 'ENG-412', branch: 'ENG-412-retry-checkouts', base: 'main', worktree: `${HOME}/api/.claude/worktrees/ENG-412-retry-checkouts`, agent: 'monitor #231' }) }),
  proposal({ id: '2002-reply', kind: 'reply', at: min(7), title: 'Reply to @amy on src/checkout/retry.ts:18', preview: 'Good catch. It now stops after five tries.', isEditable: true, agentId: 'a-mon-231', work: work('api', { forge: 'github', mr: ref(CHECKOUT), ticket: 'ENG-412', agent: 'monitor #231' }) }),
  proposal({ id: '2003-retry', kind: 'retry', at: min(12), title: 'Retry lint on #229', canAlways: true, agentId: 'a-login', work: work('api', { forge: 'github', mr: ref(LOGIN), agent: 'Login cookie path' }) }),
  proposal({ id: '2004-open', kind: 'open', at: min(31), title: 'worktree-webhook-docs · Open a PR: Describe every webhook', headline: { subject: 'worktree-webhook-docs', action: 'Open a PR', detail: 'Describe every webhook', ref: '' }, agentId: 'a-docs', work: work('docs', { forge: 'github', branch: 'worktree-webhook-docs', base: 'main', agent: 'API docs for webhooks' }) }),
  proposal({ id: '2005-comment', kind: 'comment', status: 'failed', at: hour(1), title: 'Comment on src/invoice/round.ts:42', preview: 'This rounds each line, so the total can be off by a cent.', isEditable: true, agentId: 'a-review', result: { isOk: false, message: 'HTTP 502 from gitlab.acme.dev', at: min(55) }, work: work('billing', { forge: 'gitlab', mr: ref(ROUND), ticket: 'ENG-398', agent: 'Review ENG-398' }) }),
]

export const notes = () => [
  { file: 'note-1', title: 'Pipeline passed', message: 'PR #226 is green and merged into main', detail: 'All 12 checks passed. The worktree was removed.', url: 'https://github.com/acme/api/pull/226', session: 'a-mon-231', pane: '', at: min(9), agentId: 'a-mon-231' },
  { file: 'note-2', title: 'Export timing', message: 'The export spends 31 of its 40 seconds building rows in memory', session: 'a-export', pane: '', at: min(27), agentId: 'a-export' },
  { file: 'note-3', title: 'Docs', message: 'Two webhook events have no example payload: refund.created and dispute.closed', session: 'a-docs', pane: '', at: hour(2), agentId: 'a-docs' },
]

const tally = o => ({ passed: 0, failed: 0, running: 0, manual: 0, waiting: 0, canceled: 0, job: '', ...o })
const gate = (key, name, o = {}) => ({ key: `${key}:job:71`, id: '71', kind: 'job', name, stage: 'deploy', env: '', sha: '8c1f02ad', url: '', isProduction: false, ...o })
const pipe = o => ({ forge: 'gh', host: 'github.com', name: 'CI', trigger: 'pr', sha: '8c1f02ad9e', state: 'running', stages: [], gates: [], broken: [], failed: '', pr: '', prRef: '', from: ['mine'], ...o, key: `${o.forge ?? 'gh'}:${o.host ?? 'github.com'}:${o.project}:${o.id}` })
export const pipelines = () => {
  const gl = { forge: 'gl', host: 'gitlab.acme.dev', name: '' }
  const release = { ...gl, project: 'platform/billing', id: 5512 }
  const key = 'gl:gitlab.acme.dev:platform/billing:5512'
  return [
    pipe({ ...release, number: 5512, url: 'https://gitlab.acme.dev/platform/billing/-/pipelines/5512', ref: 'v2.14.0', trigger: 'tag', state: 'manual', tally: tally({ passed: 8, manual: 1, waiting: 1, job: 'deploy-production' }), gates: [gate(key, 'deploy-production', { env: 'production', isProduction: true })], at: min(16), from: ['started'] }),
    pipe({ project: 'acme/api', id: 9912, number: 1840, url: 'https://github.com/acme/api/actions/runs/9912', ref: 'worktree-login-cookie-path', prRef: '#229', pr: LOGIN.url, state: 'failed', failed: 'lint', tally: tally({ passed: 11, failed: 1, job: 'lint' }), broken: [{ id: '301', name: 'lint', stage: '', isProduction: false, scheduled: null }], at: min(21) }),
    pipe({ project: 'acme/api', id: 9920, number: 1842, url: 'https://github.com/acme/api/actions/runs/9920', ref: 'ENG-412-retry-checkouts', prRef: '#231', pr: CHECKOUT.url, tally: tally({ passed: 7, running: 5, job: 'unit' }), at: min(6) }),
    pipe({ project: 'acme/web', id: 9907, name: 'Nightly', number: 88, url: 'https://github.com/acme/web/actions/runs/9907', ref: 'main', trigger: 'schedule', state: 'failed', failed: 'e2e', tally: tally({ passed: 4, failed: 2, running: 1, job: 'e2e-chrome' }), broken: [{ id: '310', name: 'e2e-chrome', stage: '', isProduction: false, scheduled: '2090-retry' }, { id: '311', name: 'e2e-firefox', stage: '', isProduction: false, scheduled: '2091-retry' }], at: min(38), from: ['branches'] }),
    pipe({ ...gl, project: 'platform/billing', id: 5508, number: 5508, url: 'https://gitlab.acme.dev/platform/billing/-/pipelines/5508', ref: 'ENG-398-invoice-rounding', prRef: '!128', pr: ROUND.url, state: 'passed', tally: tally({ passed: 9 }), at: hour(2), from: ['review'] }),
  ]
}

const event = (line, tag, at) => ({ line: `[${tag}] ${line}`, tag, at })
const HISTORY = [
  { task: 'b1', startedAt: min(44), ended: null, events: [
    event(`attached ${CHECKOUT.url} "Retry failed checkouts with backoff" ENG-412-retry-checkouts into main, head 4be21f0`, 'watch', min(44)),
    event('lint passed | lint ✓ · unit ⏳ · e2e · build ✓', 'stage', min(38)),
    event('@amy on src/checkout/retry.ts:18: "How many times can this try?" id=88121', 'comment', min(21)),
    event('head moved to 8c1f02ad', 'push', min(9)),
    event('build passed | lint ✓ · unit ⏳ · e2e · build ✓', 'stage', min(6)),
  ] },
]
export const monitors = () => [
  { key: 'a-mon-128:b1', agentId: 'a-mon-128', kind: 'pr', group: 'needs', state: 'action', title: 'monitor !128', target: 'platform/billing !128', url: ROUND.url, forge: 'gl', startedAt: hour(3), lastEvent: event('@sam asked for changes on the rounding test', 'review', min(3)), ended: null, waits: [], handed: [], standIn: null },
  { key: 'a-mon-231:b1', agentId: 'a-mon-231', kind: 'pr', group: 'watching', state: 'watching', title: 'monitor #231', target: 'acme/api #231', url: CHECKOUT.url, forge: 'gh', startedAt: min(44), lastEvent: HISTORY[0].events.at(-1), ended: null, waits: [], handed: [], standIn: null },
  { key: 'a-mon-tag:b1', agentId: 'a-mon-tag', kind: 'pipe', group: 'watching', state: 'watching', title: 'Watch v2.14.0', target: 'platform/billing v2.14.0', url: 'https://gitlab.acme.dev/platform/billing/-/pipelines/5512', forge: 'gl', startedAt: min(16), lastEvent: event('deploy-production waits for a person', 'manual', min(8)), ended: null, waits: [], handed: [], standIn: null },
  { key: 'a-mon-logs:b1', agentId: 'a-mon-logs', kind: 'logs', group: 'watching', state: 'stale', title: 'Watch logs on staging', target: 'web on staging', forge: null, startedAt: hour(7), lastEvent: event('no new errors in 10 minutes', 'ok', hour(1)), ended: null, waits: [], handed: [], standIn: null },
]

const watcherAgent = o => agent({ isWatcher: true, watcher: true, state: 'done', model: 'claude-sonnet-5-5', ...o })
export const moreAgents = () => [
  watcherAgent({ id: 'a-mon-128', title: 'monitor !128', repo: 'billing', role: 'monitor', monitor: true, cmd: 'Sam asked for changes.', stateSince: min(3), since: hour(3), monitors: [monitorRow({ key: 'a-mon-128:b1', description: 'MR !128 pipeline and comments', state: 'action' })] }),
  watcherAgent({ id: 'a-mon-tag', title: 'Watch v2.14.0', repo: 'billing', role: 'monitor', monitor: true, cmd: 'Watching the release.', stateSince: min(8), since: min(16), monitors: [monitorRow({ key: 'a-mon-tag:b1', description: 'Pipeline v2.14.0' })] }),
  watcherAgent({ id: 'a-w-checkout', title: 'watch Checkout errors', repo: 'api', jobId: 'job-w1', cmd: 'Two card payments timed out.', model: 'claude-haiku-5-5', stateSince: min(5), since: hour(4), last: { who: 'agent', text: 'Two card payments timed out. I reported it and I’m watching for more.' } }),
]

const COLUMNS = [{ id: '10', name: 'To do', phase: 'todo' }, { id: '20', name: 'In progress', phase: 'doing' }, { id: '30', name: 'In review', phase: 'doing' }, { id: '40', name: 'Done', phase: 'done' }]
const ticket = (key, title, o = {}) => ({ key, title, url: `${ACME}/browse/${key}`, column: '10', type: 'Story', priority: 'Medium', lane: 'mine', updated: new Date(hour(5)).toISOString(), assignee: o.lane === 'unassigned' ? undefined : { id: 'u1', name: 'dev' }, isMoving: false, startFailed: null, pr: null, ended: {}, ...o, agents: { work: null, review: null, test: null, ...o.agents } })
const ticketPr = (p, o = {}) => ({ url: p.url, ref: p.ref, repo: p.repo, title: p.title, state: 'open', at: hour(3), isDraft: false, isLive: true, pipeline: { state: 'running', job: 'unit', done: 7, total: 12 }, reviews: { approvedBy: [], required: 1, changes: false }, behind: null, hasConflict: false, monitors: [{ key: 'a-mon-231:b1', kind: 'pr', state: 'watching' }], ...o })
export const tickets = () => [
  ticket('ENG-421', 'Rate limit the public search endpoint', { lane: 'unassigned', points: 3, priority: 'High', parent: 'Platform hardening' }),
  ticket('ENG-419', 'Show the currency on refund emails', { lane: 'unassigned', points: 1, type: 'Bug' }),
  ticket('ENG-405', 'Delete expired upload links', { lane: 'unassigned', column: '20', points: 2 }),
  ticket('ENG-415', 'Stream the CSV export', { points: 5, priority: 'High' }),
  ticket('ENG-417', 'Audit log for role changes', { points: 3, startFailed: { role: 'work', message: "ENG-417: the agent didn’t start: Couldn’t start claude: no space left on device", at: min(30) } }),
  ticket('ENG-412', 'Retry failed checkouts with backoff', { column: '20', points: 3, priority: 'High', parent: 'Checkout reliability', agents: { work: 'a-checkout' }, pr: ticketPr(CHECKOUT) }),
  ticket('ENG-398', 'Round invoices once, at the end', { column: '30', type: 'Bug', points: 2, agents: { review: 'a-review' }, pr: ticketPr(ROUND, { pipeline: { state: 'passed', job: '', done: 9, total: 9 }, reviews: { approvedBy: ['sam'], required: 2, changes: false }, monitors: [] }) }),
  ticket('ENG-401', 'Describe every webhook', { column: '30', points: 1, type: 'Task', ended: { work: { id: 'a-old', how: 'finished', at: hour(6), branch: 'ENG-401-webhook-docs', hasFolder: true } } }),
  ticket('ENG-388', 'Move sessions to Redis', { column: '40', points: 5, pr: ticketPr(ghPr('api', 219, 'Move sessions to Redis'), { state: 'merged', isLive: false, pipeline: null, reviews: null, monitors: [] }) }),
]
export const ticketView = (o = {}) => ({ ...sample('tickets'), missing: [], fetch: { state: 'idle' }, fetchedAt: min(2), me: { id: 'u1', name: 'dev' }, board: { id: '42', name: 'Payments', sprint: { name: 'Sprint 42', ends: new Date(NOW + 5 * 86_400_000).toISOString() }, next: null, others: false, columns: COLUMNS }, links: {}, sessions: { 'a-checkout': { key: 'ENG-412', url: `${ACME}/browse/ENG-412` } }, opened: {}, tickets: tickets(), ...o })

const DETAILS = {
  description: 'As a shopper, I want a failed checkout to try again on its own, so that a short outage at the card provider doesn’t lose my order.\n\n## Requirements\n\n- Retry a checkout that failed with a timeout or a 5xx answer\n- Wait longer before each try, up to 30 seconds\n- Stop after five tries and tell the shopper\n\n## Acceptance criteria\n\n- A timeout followed by a success charges the card once\n- A declined card is never retried',
  components: ['Checkout'], labels: ['reliability'], reporter: 'amy',
  links: [{ how: 'blocks', key: 'ENG-430', title: 'Turn on the new card provider', url: `${ACME}/browse/ENG-430`, status: 'To do', isDone: false }],
  comments: [{ id: 'c1', by: 'sam', at: hour(4), body: 'The provider asks us to send the same idempotency key on every try.' }], commentCount: 1,
}

const draft = o => ({ board: { id: '42', name: 'Payments', project: 'ENG' }, repo: `${HOME}/api`, skill: 'dominus:ticket-write', images: [], version: 1, label: '', title: '', body: '', versions: [], fields: {}, notes: [], writer: { state: 'waiting', agentId: null, name: '' }, refused: null, filed: null, isUnseen: false, ...o })
export const drafts = () => [
  draft({ id: 'd1', ask: 'Limit exports per tenant', state: 'ready', title: '[api] Limit exports per tenant', updatedAt: min(5), isUnseen: true }),
  draft({ id: 'd2', ask: 'Warn before a card expires', state: 'writing', repo: `${HOME}/billing`, updatedAt: min(1), writer: { state: 'working', agentId: null, name: '' } }),
  draft({ id: 'd3', ask: 'Search by order number', state: 'ready', title: '[web] Search orders by number', repo: `${HOME}/web`, updatedAt: min(40), notes: [{ id: 'n1', at: min(40), text: 'Say what happens with no match.' }, { id: 'n2', at: min(40), text: 'Leave out guests.' }] }),
  draft({ id: 'd4', ask: 'Rotate the signing keys', state: 'refused', title: '[infra] Rotate the signing keys', repo: `${HOME}/infra`, updatedAt: hour(3), refused: { at: hour(3), err: 'Sprint Team is required' } }),
]

const todo = (id, title, repo) => ({ ...sample('todos').todos[0], id, title, repo, root: `${HOME}/${repo}`, createdAt: hour(26), doneAt: null })
export const todos = () => [
  todo('t1', 'Ask Amy about the refund copy', 'web'), todo('t2', 'Look into the slow export on big accounts', 'web'), todo('t3', 'Rename the billing env vars', 'billing'),
  todo('t4', 'Write the release notes for 2.14', 'docs'), todo('t5', 'Raise the staging disk quota', 'infra'),
]

let n = 0
export const line = (s, level, text, o = {}) => ({ ref: `l${++n}`, at: sec(s), place: `${SERVICE}/checkout-api-7b9d4c5f6-${o.pod ?? 'k2xaa'}/api`, pod: `checkout-api-7b9d4c5f6-${o.pod ?? 'k2xaa'}`, short: o.pod ?? 'k2xaa', container: 'api', level, text, kind: 'line', head: null, ...(o.kind ? { kind: o.kind } : {}), ...(o.head ? { head: o.head } : {}) })
const P = ['k2xaa', 'm9fzd', 'tq7zz']
export const logLines = () => {
  const out = []
  for (let s = 130; s > 62; s -= 8) out.push(line(s, 'info', `level=info msg="checkout done" order=${48100 + s} ms=${180 + (s * 7) % 90}`, { pod: P[s % 3] }))
  out.push(line(58, 'info', 'level=info msg="checkout started" order=48211', { pod: P[0] }))
  out.push(line(55, 'warn', 'level=warn msg="card provider slow" ms=2900 order=48211', { pod: P[0] }))
  out.push(line(51, 'info', 'level=info msg="checkout done" order=48210 ms=212', { pod: P[1] }))
  const bad = line(46, 'error', 'level=error msg="card payment timed out" order=48211 ms=5000', { pod: P[0] })
  out.push(bad, line(46, 'error', '    at charge (src/checkout/charge.ts:88:11)', { pod: P[0], head: bad.ref }), line(46, 'error', '    at retry (src/checkout/retry.ts:31:9)', { pod: P[0], head: bad.ref }))
  out.push(line(44, 'info', 'level=info msg="trying again" order=48211 try=2 wait_ms=800', { pod: P[0] }))
  out.push(line(39, 'info', 'level=info msg="checkout done" order=48211 ms=340', { pod: P[0] }))
  out.push(line(33, 'info', 'Pod tq7zz restarted: OOMKilled', { pod: P[2], kind: 'event' }))
  out.push(line(27, 'info', 'level=info msg="listening" port=8080 version=2.13.4', { pod: P[2] }))
  out.push(line(19, 'info', 'level=info msg="checkout started" order=48219', { pod: P[1] }))
  out.push(line(16, 'warn', 'level=warn msg="stock is low" sku=TEA-250 left=3', { pod: P[1] }))
  out.push(line(12, 'info', 'level=info msg="checkout done" order=48219 ms=198', { pod: P[1] }))
  out.push(line(4, 'info', 'level=info msg="checkout started" order=48220', { pod: P[2] }))
  return out
}
export const status = (o = {}) => ({ place: SERVICE, kind: 'deployment', say: '3 ready', tone: 'ok', total: 3, ready: 3, version: '2.13.4', rollout: null, following: null, notReady: [], restarted: null, code: null, checkedAt: NOW, ...o })
export const stream = (o = {}) => [{ type: 'open', data: { lines: logLines(), status: status(), isSettled: true, problem: null, ...o } }]

const choice = (path, name, sub, meta, tone, o = {}) => ({ id: path.split('/').at(-1), path, name, sub, meta, tone, isOpenable: true, isReadable: false, ...o })
const PLACES = {
  '': { level: 'Where', note: 'Other sources, such as ECS or Loki, will be listed here too.', choices: [choice('local', 'local', 'Docker on this machine', '6 up', 'ok'), choice('prod-eu', 'prod-eu', 'kubectl context', '9 namespaces', 'ok'), choice('staging', 'staging', 'kubectl context', 'not connected', 'off')] },
  'prod-eu': { level: 'Namespace', note: '', choices: ['billing', 'monitoring', 'search', 'shop', 'web'].map(x => choice(`prod-eu/${x}`, x, '', '', 'off')) },
  'prod-eu/shop': { level: 'Workload', note: '', choices: [choice('prod-eu/shop/cart', 'cart', 'deployment', '1 of 2 ready', 'warn', { isReadable: true }), choice(SERVICE, 'checkout-api', 'deployment', '3 ready', 'ok', { isReadable: true }), choice('prod-eu/shop/stock-sync', 'stock-sync', 'deployment', '2 ready', 'ok', { isReadable: true }), choice('prod-eu/shop/statefulset:orders-db', 'orders-db', 'statefulset', '1 ready', 'ok', { isReadable: true }), choice('prod-eu/shop/cronjob:daily-report', 'daily-report', 'cronjob', 'not running now', 'off', { isReadable: true })] },
  'prod-eu/search': { level: 'Workload', note: '', choices: [] },
  'local/shop': { level: 'Service', note: '', choices: [choice('local/shop/api', 'api', 'shop/api:dev', 'Up 3 hours', 'ok', { isReadable: true, isOpenable: false }), choice('local/shop/db', 'db', 'postgres:17', 'Up 3 hours (healthy)', 'ok', { isReadable: true, isOpenable: false }), choice('local/shop/mail', 'mail', 'mailpit:1', 'Exited (1) 2 hours ago', 'bad', { isReadable: true, isOpenable: false })] },
  staging: { level: 'Namespace', note: '', choices: [], problem: 'Unable to connect to the server: dial tcp 10.4.0.12:443: i/o timeout' },
}
export const places = ({ query }) => { const path = query.get('path') ?? ''; return ok({ path, problem: null, ...PLACES[path] }) }

const watcher = o => ({ agentId: null, jobId: '', place: '', wakeSays: ['Errors', 'Restarts', 'A failed rollout'], quietAbout: '', doing: '', until: null, endedAt: null, state: 'running', why: '', problems: [], newest: null, ...o })
export const reports = () => [
  { id: 'r12', watcherId: 'w1', watcher: 'Checkout errors', kind: 'needs_you', title: 'Card payments time out', why: 'Two payments waited 5 seconds for the card provider and failed. One worked on its second try.', next: 'Raise the provider timeout, or ask them about the slow answers.', services: [SERVICE], lines: [line(55, 'warn', 'level=warn msg="card provider slow" ms=2900 order=48211'), line(46, 'error', 'level=error msg="card payment timed out" order=48211 ms=5000')], sameAs: null, updates: [{ at: min(2), text: 'A second order timed out in the same way.' }], state: 'open', isSeen: false, at: min(5) },
  { id: 'r11', watcherId: 'w2', watcher: 'Search latency', kind: 'worth_knowing', title: 'Search is slower since 14:20', why: 'The slowest one in a hundred went from 300 to 900 ms.', next: '', services: ['prod-eu/search/search-api'], lines: [], sameAs: null, updates: [], state: 'open', isSeen: false, at: min(40) },
]
export const watchers = () => [
  watcher({ id: 'w1', jobId: 'job-w1', agentId: 'a-w-checkout', prompt: 'Tell me when checkouts fail in production', name: 'Checkout errors', reads: [SERVICE], startedAt: hour(4), mood: 'needs', say: 'Needs you', newest: 'r12' }),
  watcher({ id: 'w2', jobId: 'job-w2', prompt: 'Watch how long search takes', name: 'Search latency', reads: ['prod-eu/search/search-api', 'prod-eu/search/indexer'], startedAt: hour(6), mood: 'know', say: 'Worth a look', newest: 'r11' }),
  watcher({ id: 'w3', jobId: 'job-w3', prompt: 'Tell me if staging falls over', name: 'Staging health', reads: ['staging/shop/web'], startedAt: hour(2), mood: 'needs', say: 'Can’t read staging / shop / web', problems: [{ place: 'staging/shop/web', problem: 'Unable to connect to the server: dial tcp 10.4.0.12:443: i/o timeout' }] }),
  watcher({ id: 'w4', jobId: 'job-w4', prompt: 'Watch the release of 2.14', name: 'Release 2.14', reads: ['prod-eu/billing/invoices'], startedAt: min(16), mood: 'busy', say: 'Reading the rollout events', doing: 'Reading the rollout events' }),
  watcher({ id: 'w5', jobId: 'job-w5', prompt: 'Tell me if the daily report fails', name: 'Daily report', reads: ['prod-eu/shop/cronjob:daily-report'], startedAt: day(1), mood: 'calm', say: 'All quiet' }),
]

const box = (x, y, w, label, color) => `<rect x="${x}" y="${y}" width="${w}" height="44" rx="8" fill="#262b2a" stroke="${color}"/><text x="${x + w / 2}" y="${y + 27}" text-anchor="middle" fill="#d9e9e3" font-family="JetBrains Mono" font-size="13">${label}</text>`
const arrow = (x1, y1, x2, y2) => `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="#8aa59d" stroke-width="1.5"/><circle cx="${x2}" cy="${y2}" r="3" fill="#8aa59d"/>`
export const DRAWING = `<svg viewBox="0 0 560 300" xmlns="http://www.w3.org/2000/svg">${box(20, 20, 140, 'Checkout', '#86afe2')}${box(210, 20, 140, 'Charge card', '#86afe2')}${box(400, 20, 140, 'Order paid', '#a6e35f')}${box(210, 128, 140, 'Wait, retry', '#ffa04d')}${box(400, 236, 140, 'Tell shopper', '#f2647e')}${arrow(160, 42, 207, 42)}${arrow(350, 42, 397, 42)}${arrow(265, 64, 265, 125)}${arrow(295, 128, 295, 67)}${arrow(350, 160, 455, 233)}<text x="180" y="100" fill="#bed3cc" font-family="JetBrains Mono" font-size="12">timeout</text><text x="420" y="190" fill="#bed3cc" font-family="JetBrains Mono" font-size="12">five tries</text></svg>`

const turn = (role, at, text) => ({ role, at, text })
const TURNS = {
  'a-export': [turn('user', hour(2), 'Find out why the CSV export takes 40 seconds on big accounts'), turn('tool', min(40), 'Bash(npm run bench -- export)\nrows 182,000  build 31.2 s  write 8.1 s'), turn('tool', min(30), 'Read(src/export/rows.ts)'), turn('assistant', min(27), 'The export builds every row in memory before it writes the first one.\nOn an account with 182,000 orders that is 31 of the 40 seconds.'), turn('tool', min(14), 'Grep("toCsv", src/)\n4 files'), turn('assistant', min(11), 'The export loads every row before it writes. Should I stream the file, or page it?\n\n1. Stream the file: one request, first bytes in under a second\n2. Page it: smaller change, the browser asks for 5,000 rows at a time')],
  'a-parser': [turn('user', min(26), 'Refactor the parser into a streaming tokenizer'), turn('tool', min(20), 'Read(src/parse/tokenizer.ts)'), turn('assistant', min(12), 'The tokenizer keeps the whole file in one string. I’ll feed it chunks instead.'), turn('tool', min(6), 'Edit(src/parse/tokenizer.ts)\n+48 −31'), turn('tool', min(3), 'Bash(npm test -- parse)\n64 passed'), turn('assistant', min(1), 'Moving the string states into their own table.')],
}
export const transcript = ({ path }) => ok({ turns: [...(TURNS[path.split('/')[3]] ?? TURNS['a-export'])].reverse(), nextCursor: null })

const DIFFS = {
  'src/checkout/retry.ts': `diff --git a/src/checkout/retry.ts b/src/checkout/retry.ts
index 4be21f0..8c1f02a 100644
--- a/src/checkout/retry.ts
+++ b/src/checkout/retry.ts
@@ -12,9 +12,14 @@ import { charge } from './charge'

 const FIRST_WAIT_MS = 400
 const LONGEST_WAIT_MS = 30_000
+const MOST_TRIES = 5

-export async function retry(order: Order): Promise<Paid> {
-  for (;;) {
+export async function retry(order: Order, key: string): Promise<Paid> {
+  for (let n = 1; ; n++) {
     const r = await charge(order)
     if (r.isPaid) return r
+    if (n === MOST_TRIES) throw new CheckoutFailed(order.id)
+    await wait(Math.min(FIRST_WAIT_MS * 2 ** n, LONGEST_WAIT_MS))
   }
 }
`,
  'src/checkout/retry.test.ts': `diff --git a/src/checkout/retry.test.ts b/src/checkout/retry.test.ts
index 91ab3c1..d0f7e22 100644
--- a/src/checkout/retry.test.ts
+++ b/src/checkout/retry.test.ts
@@ -20,3 +20,8 @@ test('a timeout is tried again', async () => {
   assert.equal(card.charges, 1)
 })

+test('it stops after five tries', async () => {
+  card.alwaysTimesOut()
+  await assert.rejects(retry(order, 'key-1'), CheckoutFailed)
+  assert.equal(card.tries, 5)
+})
`,
}
const FILES = [{ path: 'src/checkout/retry.test.ts', status: 'M', add: 5, del: 0, viewed: false }, { path: 'src/checkout/retry.ts', status: 'M', add: 6, del: 2, viewed: false }]
const diffOf = ({ query }) => ok({ diff: DIFFS[query.get('path')] ?? '', isCut: false })

const full = (p, o = {}) => ({ ...p, pr: null, body: null, briefing: null, thread: null, comment: null, context: null, alwaysPlaces: [], push: null, open: null, job: null, notice: null, onto: null, images: [], ...o })
const HEAD = '8c1f02ad9e4b7710c2ff08b1d7a6e5f4c3b2a190'
const pushProposal = p => full(p, { pr: { key: 'acme/api#231', url: CHECKOUT.url, project: 'acme/api', number: 231, forge: 'github', repo: 'api', ref: '#231' }, briefing: 'Amy asked how many times a checkout can try. It now stops after five tries, with a test.', push: { local: 'ENG-412-retry-checkouts', branch: 'ENG-412-retry-checkouts', remote: 'origin', command: '', worktree: p.work.worktree, lease: '4be21f0a', head: HEAD, commits: [{ sha: '5d90c1e7aa', subject: 'Stop a checkout after five tries', added: 6, removed: 2 }, { sha: '8c1f02ad9e', subject: 'Test that it stops', added: 5, removed: 0 }], removes: [], checks: [] } })

export const CHAT = '\x1b[1mClaude Code\x1b[0m\n\n\x1b[2m> Find out why the CSV export takes 40 seconds on big accounts\x1b[0m\n\n\x1b[32m●\x1b[0m Bash(npm run bench -- export)\n  ⎿  rows 182,000  build 31.2 s  write 8.1 s\n\n\x1b[32m●\x1b[0m Read(src/export/rows.ts)\n  ⎿  Read 142 lines\n\n\x1b[36m●\x1b[0m The export loads every row before it writes. Should I stream the file,\n  or page it?\n\n\x1b[36m❯ 1. Stream the file\x1b[0m\n     One request, and the first bytes arrive in under a second\n  2. Page it\n     A smaller change: the browser asks for 5,000 rows at a time\n  3. Type something\n\n\x1b[2mEnter to select · ↑/↓ to move · Esc to cancel\x1b[0m'
export const LOGS_CHAT = '\x1b[36m●\x1b[0m Two card payments timed out. I reported it and I’m watching for more.\n\n\x1b[2m  1 monitor running\x1b[0m\n\n> '
export const WATCH_CHAT = '\x1b[36m●\x1b[0m The pipeline is running. Nothing needs you.\n\n\x1b[2m  1 monitor running\x1b[0m\n\n> '

export function fill(w) {
  const s = w.snapshot
  s.agents.push(...moreAgents())
  const mine = s.agents.find(a => a.id === 'a-mon-231')
  mine.monitors[0] = { ...mine.monitors[0], event: HISTORY[0].events.at(-1), history: HISTORY, startedAt: min(44) }
  s.proposals = proposals()
  s.notes = notes()
  s.counts = counts(s.agents, { proposals: s.proposals.length, notes: s.notes.length })
  const pipes = pipelines()
  const extraPrs = [
    { ...prs()[0], ...ghPr('web', 552, 'Stream the CSV export'), draft: true, head: 'worktree-slow-csv-export', pipeline: { state: 'passed', job: '', done: 8, total: 8 }, reviews: { approvedBy: [], required: 1, changes: true, waiting: false, threads: 1, reviewers: ['sam'] }, monitorKey: null, clone: `${HOME}/web` },
    { ...prs()[0], ...ghPr('docs', 77, 'Describe every webhook'), author: 'sam', head: 'webhook-docs', pipeline: { state: 'none', job: '', done: 0, total: 0 }, reviews: { approvedBy: ['dev'], required: 1, changes: false, waiting: false, threads: 0, reviewers: ['dev'] }, mine: false, review: true, asked: true, monitorKey: null, clone: `${HOME}/docs` },
  ]
  const first = prs()
  first[2].monitorKey = 'a-mon-128:b1'
  Object.assign(w.replies, saves, {
    'GET /v1/prs': ok({ ...sample('prs'), hosts: hosts(), counts: { mine: 3, reviewer: 2 }, prs: [...first, ...extraPrs].map(p => (p.forge === 'gh' ? { ...p, reviews: { ...p.reviews, required: 0 } } : p)) }),
    'GET /v1/pipelines': ok({ hosts: hosts(), isRefreshing: false, dismissed: [], waiting: 1, pipelines: pipes }),
    'GET /v1/monitors': ok({ monitors: monitors() }),
    'GET /v1/tickets': ok(ticketView()),
    'GET /v1/tickets/*/details': ok({ details: DETAILS, err: null }),
    'GET /v1/tickets/drafts': ok({ drafts: drafts(), unseen: 1 }),
    'POST /v1/tickets/refresh': ok({ isOk: true, message: '' }),
    'GET /v1/todos': ok({ ...sample('todos'), todos: todos() }),
    'GET /v1/watchers': ok({ watchers: watchers(), reports: reports(), limit: 10 }),
    'PATCH /v1/reports/*': ok({}),
    'GET /v1/logs/places': places,
    'GET /v1/logs/search': ok({ lines: [], total: 0, isCut: false, why: null, reach: null }),
    'GET /v1/diagrams': ok({ sessions: [{ id: 'a-checkout', title: 'Retry failed checkouts', isOpen: true, isInHistory: false, diagrams: [{ id: 'retry', title: 'How a checkout retries', width: 560, height: 300, kind: 'svg', path: '/home/dev/.local/state/dominus/diagrams/retry.png' }] }] }),
    'GET /v1/agents/*/diagrams/*/source': ok({ kind: 'svg', source: DRAWING }),
    'GET /v1/agents/*/transcript': transcript,
    'GET /v1/agents/*/terminal': ({ path }) => ok({ argv: ['claude', 'attach', path.split('/')[3]], cwd: HOME }),
    'GET /v1/agents/*/changes': ok({ root: `${HOME}/api`, branch: 'ENG-412-retry-checkouts', main: 'main', base: 'branch', files: FILES, counts: { work: 0, branch: 2 }, commits: [{ sha: '8c1f02ad9e', subject: 'Test that it stops', at: min(9) }, { sha: '5d90c1e7aa', subject: 'Stop a checkout after five tries', at: min(12) }], review: null }),
    'GET /v1/agents/*/changes/diff': diffOf,
    'GET /v1/proposals/*': ({ path }) => { const p = proposals().find(x => x.id === path.split('/')[3]); return p ? ok(p.kind === 'push' ? pushProposal(p) : full(p, { body: p.preview || null })) : fail(404, 'That approval is gone.') },
    'GET /v1/proposals/*/diff': ({ query }) => (query.get('path') ? diffOf({ query }) : ok({ from: '4be21f0a', to: HEAD, files: FILES, diff: '', isCut: false, review: null })),
  })
  w.logs = stream()
  w.pty = ({ argv }) => (argv[2] === 'a-w9' ? '\x1b[2m> Tell me if uploads slow down in production\x1b[0m\n\n\x1b[36m●\x1b[0m I’ll look for the service that takes uploads.\n\n> ' : /^a-w-/.test(argv[2] ?? '') ? LOGS_CHAT : /mon/.test(argv[2] ?? '') ? WATCH_CHAT : CHAT)
}

export function busy(w) {
  const s = w.snapshot
  const more = [
    ['b-seed', 'Seed the staging data', 'infra', 'working', 4, 'Loading 40,000 orders into staging.'],
    ['b-emoji', 'Emoji in product names', 'web', 'working', 8, 'Two of five tests still fail on skin tones.'],
    ['b-deps', 'Update the test runner', 'billing', 'done', 22, 'The test runner is on its newest version and everything passes.'],
    ['b-search', 'Why search misses hyphens', 'web', 'done', 37, 'The index splits words on hyphens. I wrote up two ways to fix it.'],
    ['b-alerts', 'Quiet the disk alert', 'infra', 'done', 66, 'The alert now waits ten minutes before it fires.'],
    ['b-refund', 'Refund rounding', 'billing', 'done', 95, 'Refunds use the same rounding as invoices now.'],
    ['b-notes', 'Draft the release notes', 'docs', 'idle', 130, 'Waiting for the last two pull requests.'],
    ['b-tax', 'Tax rates for Norway', 'billing', 'idle', 190, 'Paused until the new rates are out.'],
  ]
  s.agents.push(...more.map(([id, title, repo, state, at, text]) => agent({ id, title, repo, state, stateSince: min(at), since: min(at + 60), last: { who: 'agent', text } })))
  s.counts = counts(s.agents, { proposals: s.proposals.length, notes: s.notes.length })
  const body = w.replies['GET /v1/prs'].body
  const pr = (make, repo, number, title, state, done, total, o = {}) => ({ ...body.prs[3], ...make(repo, number, title), draft: false, pipeline: { state, job: 'unit', done, total }, reviews: { approvedBy: [], required: 0, changes: false, waiting: true, threads: 0, reviewers: [] }, ...o })
  body.prs.push(
    pr(ghPr, 'web', 548, 'Search orders by number', 'running', 5, 8), pr(ghPr, 'infra', 91, 'Wait before the disk alert fires', 'passed', 4, 4), pr(ghPr, 'web', 544, 'Emoji in product names', 'failed', 8, 8), pr(ghPr, 'docs', 74, 'Explain refund webhooks', 'passed', 3, 3),
    pr(glPr, 'billing', 131, 'Use one rounding rule for refunds', 'manual', 8, 10, { reviews: { approvedBy: ['sam'], required: 2, changes: false, waiting: true, threads: 0, reviewers: ['sam'] } }), pr(ghPr, 'api', 224, 'Delete expired upload links', 'passed', 12, 12), pr(ghPr, 'api', 218, 'Log who changed a role', 'pending', 0, 12), pr(ghPr, 'web', 539, 'Remember the last filter', 'passed', 8, 8, { mine: false, review: true, author: 'amy' }),
  )
  body.counts = { mine: 10, reviewer: 3 }
  const at = (key, target, url, line, t) => ({ ...monitors()[1], key, agentId: key, title: target, target, url, startedAt: hour(2), lastEvent: { line, tag: 'stage', at: min(t) } })
  w.replies['GET /v1/monitors'].body.monitors.push(
    at('x1', 'acme/web #548', 'https://github.com/acme/web/pull/548', '[stage] lint passed', 2), at('x2', 'acme/infra #91', 'https://github.com/acme/infra/pull/91', '[review] waiting for a review', 19), at('x3', 'platform/billing !131', 'https://gitlab.acme.dev/platform/billing/-/merge_requests/131', '[manual] deploy-staging waits', 24), at('x4', 'acme/api #224', 'https://github.com/acme/api/pull/224', '[pipeline] passed', 51), at('x5', 'acme/api #218', 'https://github.com/acme/api/pull/218', '[push] head moved to 77c01e2a', 4),
  )
}

const REST = [['board', 8, 24], ['sessions', 4, 24]]
export function beside(type, w, h, o = {}) {
  if (w > 14) return layout([type, 0, 0, w, h, o], ...(w < 18 ? [['notes', w, 0, 18 - w, h]] : []), ['sessions', 0, h, 9, 14], ['todo', 9, h, 8, 14])
  const [right] = REST[0]
  const below = type === 'sessions' ? 'todo' : 'sessions'
  const total = Math.max(32, h + 4)
  return layout([type, 0, 0, w, h, o], ...(total - h >= 4 ? [[below, 0, h, Math.min(w, below === 'todo' ? 8 : 9), Math.min(total - h, 24)]] : []), ...(18 - w >= 8 && type !== 'board' ? [[right, w, 0, 18 - w, 24]] : [['notes', w, 0, Math.min(8, 18 - w), 14], ['approvals', w, 14, Math.min(9, 18 - w), 18]]))
}

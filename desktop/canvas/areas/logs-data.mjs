import { NOW, min, hour, day, HOME, ok, agent, agents, counts } from '../world.mjs'
import { Lines } from '../../../backend/services/logs/stream.ts'
import { kubeStatus } from '../../../backend/services/logs/kube.ts'
import { pickedLabel } from '../../../backend/services/logs/say.ts'
import { sayRule } from '../../../backend/services/logs/wake.ts'
process.env.TZ = 'America/New_York'

export const sec = n => NOW - n * 1000
export const created = body => ({ status: 201, type: 'application/json', body })
export const NONE = { status: 204, type: '', body: null }
const refs = new Map()
export const keep = lines => (lines.forEach(l => refs.set(l.ref, l)), lines)
export const lineOf = ref => refs.get(ref)

export const WORKER = ['prod', 'shop', 'checkout-worker']
export const API = ['prod', 'shop', 'api']
export const STAGING = ['staging', 'shop', 'api']
export const LOCAL = ['local', 'shop', 'api']
export const HASH = '7b9d4c5f6'
const podOf = { k2xaa: `checkout-worker-${HASH}-k2xaa`, p8mbb: `checkout-worker-${HASH}-p8mbb`, tq7zz: `checkout-worker-${HASH}-tq7zz`, hn4cc: 'checkout-worker-3f2c1ab9d-hn4cc', aq2rv: 'api-5f6d7c8b9-aq2rv', bw9tn: 'api-5f6d7c8b9-bw9tn' }
export const pod = short => podOf[short]

export function build(path, container, rows) {
  const reader = new Lines()
  return keep(rows.map(([ago, short, text, o]) => {
    const at = NOW - Math.round(ago * 1000)
    const name = podOf[short] ?? short
    const place = [...path, name, container].join('/')
    if (o?.isEvent) return { ref: `E${at.toString(36)}`, at, place: [...path, name].join('/'), pod: name, short, container: '', level: o.isBad ? 'warn' : 'info', text, kind: 'event', head: null }
    return reader.read({ key: `${name}/${container}`, place, pod: name, short, container }, new Date(at).toISOString(), text).line
  }))
}
const ev = (ago, short, text, isBad = false) => [ago, short, text, { isEvent: true, isBad }]
const j = o => JSON.stringify(o)

const steady = (from, to, step = 4.3) => {
  const out = []
  let n = 0
  for (let s = from; s > to; s -= step) {
    const i = n++
    const p = ['k2xaa', 'p8mbb', 'tq7zz'][i % 3]
    out.push(i % 4 === 0 ? [s, p, `heartbeat ok queue_depth=${14 - (i % 9)}`] : i % 4 === 1 ? [s, p, j({ level: 'info', msg: 'order charged', order: { id: 48100 + i, total: 42.5 + i, currency: 'EUR' }, ms: 180 + ((i * 37) % 160) })] : i % 4 === 2 ? [s, p, `level=info msg="receipt sent" order=${48099 + i} provider=mailer ms=${60 + ((i * 13) % 50)}`] : [s, p, `GET /healthz status=200 ms=${2 + (i % 5)}`])
  }
  return out
}
export const workerRows = [
  ...steady(420, 118),
  [116, 'k2xaa', 'DEBUG opening a pool of 10 connections to postgres'],
  [113.4, 'p8mbb', j({ level: 'info', msg: 'order picked up', order: { id: 48211, total: 129.9, currency: 'EUR' }, customer: { id: 7731, region: 'eu-west-1' }, attempt: 1 })],
  [109, 'tq7zz', 'level=warn msg="memory high" mem_mb=497 limit_mb=512'],
  [104.2, 'tq7zz', 'level=error msg="worker killed" signal=9 reason=OOMKilled'],
  ev(102, 'tq7zz', 'tq7zz restarted for the 2nd time: OOMKilled, exit 137', true),
  [97.5, 'tq7zz', 'level=info msg="worker ready" version=8d41e07 concurrency=4'],
  [92, 'k2xaa', 'heartbeat ok queue_depth=11'],
  [88.1, 'p8mbb', j({ level: 'warn', msg: 'payment provider slow', provider: 'stripe', ms: 2911, order: { id: 48211 } })],
  [81, 'k2xaa', 'DEBUG cache hit key=prices:eu ttl=240'],
  [76.3, 'p8mbb', 'TimeoutError: charge exceeded 10s order=48211 provider=stripe'],
  [76.299, 'p8mbb', '    at charge (src/payments/stripe.ts:88:11)'],
  [76.298, 'p8mbb', '    at retry (src/queue/retry.ts:41:7)'],
  [76.297, 'p8mbb', '    at handleOrder (src/worker/order.ts:126:5)'],
  [76.296, 'p8mbb', '    at runJob (src/worker/run.ts:58:3)'],
  [76.295, 'p8mbb', '    at async Promise.all (index 2)'],
  [76.294, 'p8mbb', '    at async main (src/worker/main.ts:19:1)'],
  [74, 'p8mbb', 'level=warn msg="job retry scheduled" order=48211 attempt=2 delay=15s'],
  [70.2, 'k2xaa', j({ level: 'info', msg: 'order charged', order: { id: 48212, total: 18, currency: 'EUR' }, ms: 204 })],
  [64, 'tq7zz', 'GET /healthz status=200 ms=3'],
  [58.6, 'p8mbb', j({ level: 'info', msg: 'order charged', order: { id: 48211, total: 129.9, currency: 'EUR' }, attempt: 2, ms: 611 })],
  [55, 'k2xaa', 'level=info msg="receipt sent" order=48212 provider=mailer ms=71'],
  [49.7, 'p8mbb', 'level=info msg="receipt sent" order=48211 provider=mailer ms=66'],
  [44, 'tq7zz', 'DEBUG prefetch 4 jobs from orders.checkout'],
  [40.5, 'tq7zz', j({ level: 'info', msg: 'order picked up', order: { id: 48213, total: 64.2, currency: 'USD' }, customer: { id: 7802, region: 'us-east-1' }, attempt: 1 })],
  [36, 'k2xaa', 'heartbeat ok queue_depth=9'],
  [31.8, 'tq7zz', j({ level: 'error', msg: 'card declined', order: { id: 48213 }, code: 'insufficient_funds', customer: { id: 7802 } })],
  [27, 'p8mbb', 'GET /healthz status=200 ms=2'],
  [22.4, 'k2xaa', j({ level: 'info', msg: 'order charged', order: { id: 48214, total: 9.99, currency: 'EUR' }, ms: 188 })],
  [17, 'k2xaa', 'level=info msg="receipt sent" order=48214 provider=mailer ms=64'],
  [12.2, 'p8mbb', 'heartbeat ok queue_depth=7'],
  [7, 'tq7zz', 'DEBUG cache miss key=prices:us'],
  [3.1, 'p8mbb', j({ level: 'info', msg: 'order picked up', order: { id: 48215, total: 310, currency: 'EUR' }, customer: { id: 7644, region: 'eu-west-1' }, attempt: 1 })],
]
export const hourLines = build(WORKER, 'worker', [...steady(1200, 118, 0.2), ...workerRows.slice(steady(420, 118).length)]).slice(-5000)
export const workerLines = build(WORKER, 'worker', workerRows)
export const find = text => workerLines.find(l => l.text.includes(text))
export const trace = workerLines.filter(l => l === find('TimeoutError') || l.head === find('TimeoutError').ref)

const apiRows = []
for (let i = 0; i < 70; i++) {
  const s = 300 - i * 4.2
  const p = i % 2 ? 'bw9tn' : 'aq2rv'
  apiRows.push(i === 47 ? [s, p, j({ level: 'error', msg: 'checkout failed', path: '/v1/orders/48211/pay', status: 502, upstream: 'checkout-worker' })] : i === 58 ? [s, p, 'level=warn msg="slow response" path=/v1/orders ms=2950'] : [s, p, `${i % 3 ? 'GET' : 'POST'} /v1/${['orders', 'orders/482' + (10 + (i % 6)), 'carts', 'prices'][i % 4]} status=${i % 3 ? 200 : 202} ms=${9 + ((i * 7) % 60)}`])
}
export const apiLines = build(API, 'api', apiRows)
export const hourApi = build(API, 'api', Array.from({ length: 5000 }, (_, i) => { const x = apiRows[i % apiRows.length]; return [(5000 - i) * 0.25, x[1], x[2]] }))
export const localLines = build(LOCAL, 'api', [
  [64, 'shop-api-1', 'Listening on http://0.0.0.0:8080'], [58, 'shop-api-1', 'GET /v1/orders status=200 ms=12'], [41, 'shop-api-1', j({ level: 'info', msg: 'order created', order: { id: 12 } })], [20, 'shop-api-1', 'level=warn msg="no STRIPE_URL set, using the fake one"'], [6, 'shop-api-1', 'GET /v1/orders/12 status=200 ms=9'],
].map(([a, p, t]) => [a, p, t])).map(l => ({ ...l, short: 'api' }))

export const stagingLines = build(STAGING, 'api', apiRows.map(([a, p, t], i) => [a + 1.3, p, i === 60 ? 'level=error msg="no such column" table=orders column=currency' : t]))
const unit = (short, o = {}) => ({ pod: podOf[short] ?? short, short, containers: 1, ready: true, isStarted: true, isRunning: true, group: 'ready', groupName: 'Ready', tone: 'ok', say: '', restarts: 0, ageS: 3600, hash: HASH, ...o })
const crash = { ready: false, isRunning: false, group: 'crash', groupName: 'Crashing', tone: 'bad', say: 'CrashLoopBackOff, 6 restarts', restarts: 6 }
export function status(path, o = {}) {
  const f = { kind: 'deployment', name: path[2], selector: '', want: 3, ready: 3, version: '8d41e07', rollout: null, progressAt: 0, print: '', isPastDeadline: false, ...o.found }
  return kubeStatus({ source: 'kubernetes', path }, path.length > 3 ? null : f, o.units ?? ['k2xaa', 'p8mbb', 'tq7zz'].map(s => unit(s)), { now: NOW, progressAt: o.progressAt ?? NOW, stalledMs: 180_000, following: o.following ?? null, restarted: o.restarted ?? null, code: null })
}
export const RESTARTED = { pod: podOf.tq7zz, short: 'tq7zz', at: sec(102) }
export const workerStatus = status(WORKER, { restarted: RESTARTED })
export const podStatus = (short, path = WORKER) => status([...path, podOf[short]], { units: [unit(short, short === 'tq7zz' ? { restarts: 2, say: '2 restarts' } : {})], restarted: short === 'tq7zz' ? RESTARTED : null })
export const crashStatus = status(WORKER, { found: { ready: 1 }, restarted: { ...RESTARTED, at: sec(48) }, units: [unit('k2xaa'), unit('tq7zz', crash), unit('p8mbb', { ...crash, group: 'oom', groupName: 'Out of memory', say: 'OOMKilled, 3 restarts', restarts: 3 })] })
const rollout = progressAt => status(WORKER, { found: { ready: 3, version: '9e0f1a2', rollout: { version: '9e0f1a2', updated: 2, ready: 3, want: 3, startedAt: min(6) } }, progressAt, units: [unit('k2xaa'), unit('p8mbb', { ready: false, group: 'notready', groupName: 'Not ready', tone: 'warn' }), unit('hn4cc')] })
export const rolloutStatus = rollout(min(1))
export const stalledStatus = rollout(min(5))
for (const x of [rolloutStatus, stalledStatus]) x.rollout.startedAt = min(6)
export const manyStatus = status(['prod', 'shop', 'image-resizer'], { found: { want: 5000, ready: 4920, version: '5.2.0' }, following: { n: 50, of: 5000 }, units: [] })
export const apiStatus = status(API, { found: { want: 2, ready: 2, version: '1.8.2' }, units: [unit('aq2rv'), unit('bw9tn')] })
export const stagingStatus = { ...apiStatus, place: 'staging/shop/api', version: '1.9.0-rc2' }
export const localStatus = { ...workerStatus, place: 'local/shop/api', kind: 'container', say: 'Up 2 hours', total: 1, ready: 1, version: 'shop-api:dev', restarted: null, notReady: [], code: `${HOME}/api` }

const p = (short, say = '', age = '1h') => ({ pod: podOf[short] ?? short, short, say, age })
export const groups = {
  worker: [{ id: 'ready', name: 'Ready', tone: 'ok', count: 3, pods: [p('tq7zz', '2 restarts'), p('k2xaa'), p('p8mbb')] }],
  crash: [{ id: 'oom', name: 'Out of memory', tone: 'bad', count: 1, pods: [p('p8mbb', 'OOMKilled, 3 restarts')] }, { id: 'crash', name: 'Crashing', tone: 'bad', count: 1, pods: [p('tq7zz', 'CrashLoopBackOff, 6 restarts')] }, { id: 'ready', name: 'Ready', tone: 'ok', count: 1, pods: [p('k2xaa')] }],
  rollout: [{ id: 'notready', name: 'Not ready', tone: 'warn', count: 1, pods: [p('p8mbb', '', '5m')] }, { id: 'ready', name: 'Ready', tone: 'ok', count: 2, pods: [p('k2xaa', '', '6m'), p('hn4cc', 'old version', '2d')] }],
  many: [
    { id: 'crash', name: 'Crashing', tone: 'bad', count: 31, pods: Array.from({ length: 20 }, (_, i) => { const s = `x${(i * 7919 + 1237).toString(36).padStart(4, '2')}`; return p(`image-resizer-9c8b7d6f5-${s}`, `CrashLoopBackOff, ${40 - i} restarts`, `${3 + i}h`) }).map(x => ({ ...x, short: x.pod.split('-').at(-1) })) },
    { id: 'starting', name: 'Starting', tone: 'warn', count: 49, pods: [] },
    { id: 'ready', name: 'Ready', tone: 'ok', count: 4920, pods: [] },
  ],
}

const c = (parent, id, o = {}) => ({ id, path: [...parent, id].join('/'), name: id.replace(/^(statefulset|daemonset|cronjob|job):/, ''), sub: '', meta: '', tone: 'ok', isOpenable: true, isReadable: parent.length >= 2, ...o })
const places = {
  '': { level: 'Where', note: 'Other sources, such as ECS or Loki, will be listed here too.', choices: [c([], 'local', { sub: 'Docker on this machine', meta: '4 up' }), c([], 'prod', { sub: 'kubectl context', meta: '4 namespaces' }), c([], 'staging', { sub: 'kubectl context', meta: '3 namespaces' }), c([], 'dev', { sub: 'kubectl context', meta: 'not connected', tone: 'off' })] },
  prod: { level: 'Namespace', choices: ['billing', 'monitoring', 'search', 'shop'].map(n => c(['prod'], n, { tone: 'off' })) },
  staging: { level: 'Namespace', choices: ['billing', 'search', 'shop'].map(n => c(['staging'], n, { tone: 'off' })) },
  'prod/shop': { level: 'Workload', choices: [c(WORKER.slice(0, 2), 'api', { sub: 'deployment', meta: '2/2' }), c(WORKER.slice(0, 2), 'cart', { sub: 'deployment', meta: '0/2', tone: 'bad' }), c(WORKER.slice(0, 2), 'checkout-worker', { sub: 'deployment', meta: '3/3' }), c(WORKER.slice(0, 2), 'job:import-prices', { sub: 'job', meta: 'failed', tone: 'bad' }), c(WORKER.slice(0, 2), 'daemonset:log-shipper', { sub: 'daemonset', meta: '5/6', tone: 'warn' }), c(WORKER.slice(0, 2), 'cronjob:nightly-cleanup', { sub: 'cronjob', meta: 'ran 02:00', tone: 'off' }), c(WORKER.slice(0, 2), 'old-storefront', { sub: 'deployment', meta: '0/0', tone: 'off' }), c(WORKER.slice(0, 2), 'statefulset:redis', { sub: 'statefulset', meta: '1/1' })] },
  'prod/shop/checkout-worker': { level: 'Pod', choices: ['p8mbb', 'tq7zz', 'k2xaa'].map(s => c(WORKER, podOf[s], { name: s, sub: podOf[s], meta: s === 'tq7zz' ? '2 restarts' : 'ready' })) },
}
places[`prod/shop/checkout-worker/${podOf.p8mbb}`] = { level: 'Container', choices: [c([...WORKER, podOf.p8mbb], 'worker', { tone: 'off', isOpenable: false })] }
places.local = { level: 'Project', choices: [c(['local'], 'billing', { sub: `${HOME}/billing`, meta: '2 up', tone: 'bad', isReadable: true }), c(['local'], 'shop', { sub: `${HOME}/api`, meta: '4 up', isReadable: true }), c(['local'], '_other', { name: 'other containers', meta: '1 container', tone: 'off', isReadable: true })] }
places['local/shop'] = { level: 'Service', choices: [c(['local', 'shop'], 'api', { sub: 'shop-api:dev', meta: 'Up 2 hours', isOpenable: false }), c(['local', 'shop'], 'postgres', { sub: 'postgres:18', meta: 'Up 2 hours (healthy)', isOpenable: false }), c(['local', 'shop'], 'worker', { sub: 'shop-worker:dev', meta: '2 up' })] }
places['local/shop/worker'] = { level: 'Container', choices: [c(['local', 'shop', 'worker'], 'shop-worker-1', { name: 'worker-1', sub: 'shop-worker-1', meta: 'Up 2 hours', isOpenable: false }), c(['local', 'shop', 'worker'], 'shop-worker-2', { name: 'worker-2', sub: 'shop-worker-2', meta: 'Up 2 hours', isOpenable: false })] }
export const placesReply = (change = {}) => ({ query }) => {
  const path = query.get('path') ?? ''
  const at = change[path] ?? places[path]
  return ok({ path, level: '', problem: null, note: '', choices: [], ...at })
}
export const choice = c
export const wheres = places['']

export const opened = (lines, st, o = {}) => [{ type: 'open', data: { lines, status: st, problem: null, isSettled: true, ...o } }]
export const streams = ({ place }) => {
  const path = place.split('/').map(decodeURIComponent)
  const is = x => path.slice(0, x.length).join('/') === x.join('/')
  if (is(WORKER)) return path.length > 3 ? opened(workerLines.filter(l => l.place.startsWith(place)), podStatus(path[3].split('-').at(-1))) : opened(workerLines, workerStatus)
  if (is(API)) return opened(apiLines, apiStatus)
  if (is(STAGING)) return opened(stagingLines, stagingStatus)
  return opened(localLines, localStatus)
}
export const setLive = (w, paths, o = {}) => { w.storage.local['dominus.logs.live'] = JSON.stringify({ paths, isSplit: paths.length === 2, ...o }) }

export const DOCKER_WORKER = ['local', 'shop', 'worker']
export const dockerLines = build(DOCKER_WORKER, 'worker', Array.from({ length: 24 }, (_, i) => [130 - i * 5, `shop-worker-${1 + (i % 2)}`, i % 5 === 3 ? 'level=warn msg="no STRIPE_URL set, using the fake one"' : `heartbeat ok queue_depth=${i % 4}`])).map(l => ({ ...l, short: l.pod.replace('shop-', '') }))
export const dockerStatus = { ...localStatus, place: 'local/shop/worker', say: '2 up', total: 2, ready: 2 }
export const dockerGroups = [{ id: 'ready', name: 'Up', tone: 'ok', count: 2, pods: [1, 2].map(n => ({ pod: `shop-worker-${n}`, short: `worker-${n}`, say: 'Up 2 hours', age: '2h' })) }]
export const zeroStatus = status(WORKER, { found: { want: 0, ready: 0 }, units: [] })
export const downStatus = status(WORKER, { found: { ready: 0 }, units: ['k2xaa', 'p8mbb', 'tq7zz'].map(x => unit(x, crash)) })
export const cronStatus = status(['prod', 'shop', 'cronjob:nightly-cleanup'], { found: { kind: 'cronjob', name: 'nightly-cleanup' }, units: [] })
export const goneStatus = status([...WORKER, podOf.p8mbb], { units: [] })
export const finishingStatus = status(WORKER, { found: { ready: 2, version: '9e0f1a2', rollout: { version: '9e0f1a2', updated: 3, ready: 2, want: 3, startedAt: min(4) } }, progressAt: min(1), units: [unit('k2xaa')] })
export const detailsReply = (st, groups, o = {}) => ({ query }) => ok(query.get('reach') ? { inside: null, details: null, reach: o.reach ?? null } : { inside: null, details: { status: st, groups: query.get('find') ? (o.found ?? []) : groups, events: [], eventsProblem: null }, reach: null })

export const PICK = 'k12'
export const commentOf = (id, lines, thread, state, o = {}) => ({ id, chatId: 'prod', selection: PICK, refs: lines.map(l => l.ref), lines, thread: thread.map(([by, text, at, via = null]) => ({ by, text, at, via })), state, typed: state === 'waiting' ? `[comment ${id} · ${pickedLabel(lines, PICK)}] ${thread.at(-1)[1]}` : null, at: thread[0][2], ...o })

export const chatAgent = (o = {}) => agent({ id: 'a-logs-prod', jobId: 'job-logs-prod', title: 'prod logs', role: 'logs', repo: 'projects', cwd: HOME, state: 'done', cmd: 'tq7zz ran out of memory twice, on orders with many items.', since: min(22), stateSince: min(4), ctx: 24_000, lane: null, last: { who: 'agent', text: 'tq7zz ran out of memory twice, on orders with many items.' }, ...o })
export const CHAT_TEXT = [
  '\x1b[38;5;173m ▐▛███▜▌\x1b[0m   \x1b[1mClaude Code\x1b[0m',
  '\x1b[38;5;173m▝▜█████▛▘\x1b[0m  Opus 5.5 · ~/projects',
  '',
  '\x1b[48;5;237m> Why did tq7zz restart?                                                       \x1b[0m',
  '',
  '\x1b[32m●\x1b[0m dominus - search_logs \x1b[2m(place: "prod/shop/checkout-worker", q: "memory")\x1b[0m',
  '  \x1b[2m⎿  6 lines\x1b[0m',
  '',
  '● tq7zz ran out of memory twice, on orders with many items. At 15:02:11 it used',
  '  497 of 512 MB, and it was killed 5 seconds later.',
  '',
  '\x1b[2m─────────────────────────────────────────────────────────────────────────────────\x1b[0m',
  '> ',
].join('\n')
export const withChat = (w, o = {}) => {
  const a = chatAgent(o)
  w.snapshot.agents = [...agents(), a]
  w.snapshot.counts = counts(w.snapshot.agents)
  w.replies['GET /v1/logs/chats'] = ok({ chats: [{ id: 'prod', agentId: a.id, jobId: a.jobId, state: a.isStopped ? 'stopped' : 'running' }] })
  w.pty = CHAT_TEXT
  return a
}

export const base = w => {
  w.logs = streams
  w.replies['GET /v1/logs/places'] = placesReply()
  w.replies['PUT /v1/logs/chats/*/view'] = NONE
  w.replies['GET /v1/agents/*/terminal'] = ok({ argv: ['claude', 'attach'], cwd: HOME })
  w.replies['GET /v1/logs/status'] = ({ query }) => query.get('reach') ? ok({ inside: null, details: null, reach: Date.parse('2026-12-17T09:12:00-05:00') }) : ok({ inside: null, details: { status: workerStatus, groups: groups.worker, events: [], eventsProblem: null }, reach: null })
  w.replies['POST /v1/logs/selections'] = ({ body }) => created({ id: PICK, label: pickedLabel(body.refs.map(lineOf).filter(Boolean), PICK), refs: body.refs })
  w.replies['PATCH /v1/reports/*'] = ok({})
}

const RULES = [{ on: 'lines', level: 'error' }, { on: 'pods' }]
export const watcher = o => ({ jobId: `job-${o.id}`, agentId: `a-${o.id}`, prompt: '', place: o.reads?.[0] ?? '', name: '', reads: [], wakeOn: RULES, wakeSays: (o.wakeOn ?? RULES).map(sayRule), quietAbout: '', doing: '', until: null, startedAt: hour(3), endedAt: null, state: 'running', why: '', mood: 'calm', say: 'All quiet', problems: [], newest: null, ...o })
export const report = o => ({ watcherId: 'wchk01', watcher: 'Checkout errors', kind: 'needs_you', title: '', why: '', next: '', services: ['prod/shop/checkout-worker'], lines: [], sameAs: null, updates: [], state: 'open', isSeen: true, at: min(50), ...o })

export const W = {
  blind: watcher({ id: 'wstg08', name: 'Staging API', prompt: 'Tell me if staging breaks.', reads: ['staging/shop/api'], startedAt: hour(2), mood: 'needs', say: 'Can’t read staging / shop / api', problems: [{ place: 'staging/shop/api', problem: 'staging isn’t answering' }] }),
  fresh: watcher({ id: 'wnew09', name: 'Tell me when refunds start', prompt: 'Tell me when refunds start to fail.', reads: [], agentId: null, wakeOn: [{ on: 'lines', level: 'error' }], startedAt: sec(20), mood: 'busy', say: 'Starting' }),
  held: watcher({ id: 'whld10', name: 'Watch the import job.', prompt: 'Watch the import job.', reads: [], jobId: '', agentId: null, startedAt: min(6), mood: 'needs', say: 'Waiting for you to trust its folder, on the Board' }),
  checkout: watcher({ id: 'wchk01', name: 'Checkout errors', prompt: 'Tell me if checkouts start to fail in prod, and whether any customers notice.', reads: ['prod/shop/checkout-worker', 'prod/shop/api'], quietAbout: 'a single charge that works on the next try', startedAt: hour(5), mood: 'needs', say: 'Needs you', newest: 'r31' }),
  orders: watcher({ id: 'word02', name: 'Order API errors', prompt: 'Watch the order API for 5xx answers.', reads: ['prod/shop/api'], startedAt: hour(4), mood: 'know', say: 'Worth a look', newest: 'r34' }),
  web: watcher({ id: 'wweb03', name: 'Web rollout', prompt: 'Tell me when the web rollout is done, or if it gets stuck.', reads: ['prod/shop/web'], startedAt: min(38), until: NOW + 3 * 3_600_000, mood: 'busy', doing: 'Checking the two new web pods', say: 'Checking the two new web pods' }),
  invoices: watcher({ id: 'winv04', name: 'Invoice rounding', prompt: 'Tell me if an invoice total is off by a cent.', reads: ['prod/billing/invoices'], startedAt: hour(9), newest: 'r28' }),
}
const over = (id, name, why, state, hours) => watcher({ id, name, reads: ['prod/shop/api'], agentId: null, state, mood: state === 'failed' ? 'failed' : 'off', why, say: why, startedAt: hour(hours + 2), endedAt: hour(hours) })
export const REASONS = [over('wend11', 'Cart totals', 'It ran until you said', 'stopped', 2), over('wend12', 'Login failures', 'You stopped it', 'stopped', 3), over('wend13', 'Email bounces', 'The computer restarted', 'stopped', 5), over('wend14', 'Search index', 'Its session is gone', 'stopped', 7), over('wend15', 'Import job', 'Its start was dismissed on the Board', 'stopped', 9), over('wend16', 'Web errors', 'Its session failed', 'failed', 11), over('wend17', 'Price feed', 'It didn’t start', 'failed', 12), over('wend18', 'Search latency', 'Its session kept ending', 'failed', 13), over('wend19', 'Stock levels', 'It stopped waiting, and its session could not be stopped to start it again', 'failed', 14)]
export const ENDED = [
  watcher({ id: 'wold05', name: 'Nightly cleanup', prompt: 'Tell me if the nightly cleanup fails.', reads: ['prod/shop/cronjob:nightly-cleanup'], agentId: null, state: 'stopped', mood: 'off', why: 'It ran until you said', say: 'It ran until you said', startedAt: day(1), endedAt: hour(7), newest: 'r20' }),
  watcher({ id: 'wcsv06', name: 'CSV export speed', prompt: 'Tell me if a CSV export takes longer than 20 seconds.', reads: ['staging/shop/web'], agentId: null, state: 'stopped', mood: 'off', why: 'You stopped it', say: 'You stopped it', startedAt: day(2), endedAt: day(1) }),
  watcher({ id: 'wsrc07', name: 'Search latency', prompt: 'Watch how slow search gets.', reads: ['prod/search/search'], agentId: null, state: 'failed', mood: 'failed', why: 'Its session kept ending', say: 'Its session kept ending', startedAt: day(3), endedAt: day(2) }),
]
export const R = {
  memory: report({ id: 'r31', isSeen: false, title: 'Checkout workers run out of memory on big orders', why: 'tq7zz was killed twice while it charged orders with more than 200 items. Each time, the order waited for another worker.', next: 'Raise the memory limit of checkout-worker to 1 GB, then look at how it loads the items.', lines: [find('memory high'), find('worker killed')], at: min(46), updates: [
    { at: min(41), text: 'It happened again, on order 48190.' },
    { at: min(29), text: 'k2xaa is at 480 of 512 MB too.' },
    { at: min(17), text: 'Three customers saw an error page. All three paid on the next try.' },
    { at: min(9), text: 'Orders wait 40 seconds now, up from 2.' },
    { at: sec(60), text: 'tq7zz was killed again, at 15:02.' },
  ] }),
  pay: report({ id: 'r32', watcherId: 'word02', watcher: 'Order API errors', kind: 'worth_knowing', title: 'A payment answered 502', why: 'It waited for a checkout worker that was killed.', services: ['prod/shop/api'], sameAs: 'r31', at: sec(95), lines: [apiLines.find(l => l.text.includes('checkout failed'))] }),
  slow: report({ id: 'r34', watcherId: 'word02', watcher: 'Order API errors', kind: 'worth_knowing', isSeen: false, title: 'The order list is slower than this morning', why: 'GET /v1/orders takes 2.9 seconds at worst, up from 0.4. No request failed.', next: 'Check whether the new status filter uses an index.', services: ['prod/shop/api'], at: min(24), lines: [apiLines.find(l => l.text.includes('slow response'))], updates: [{ at: sec(45), text: 'It happened again, on GET /v1/orders.' }] }),
  stripe: report({ id: 'r33', kind: 'worth_knowing', title: 'Stripe took 3 seconds to answer', why: 'The charge went through on the second try.', at: sec(80), lines: [find('payment provider slow')] }),
  declined: report({ id: 'r26', kind: 'worth_knowing', title: 'More cards were declined than usual', why: '14 in an hour, up from 3. All have the same reason, insufficient funds.', state: 'done', at: hour(3) }),
  pool: report({ id: 'r24', title: 'Workers could not reach Postgres for a minute', why: 'The database restarted at 11:20. Every order was charged afterwards.', state: 'done', at: hour(3.7), updates: [{ at: hour(3.5), text: 'It ended by itself.' }] }),
  old: report({ id: 'r21', kind: 'worth_knowing', title: 'One order was charged twice in the log', why: 'It was the same line written twice.', state: 'replaced', at: hour(4.4) }),
  fine: report({ id: 'r28', watcherId: 'winv04', watcher: 'Invoice rounding', kind: 'all_fine', title: '212 invoices, and every total adds up', why: 'None is off by a cent.', services: ['prod/billing/invoices'], at: hour(1), lines: [] }),
  nightly: report({ id: 'r20', watcherId: 'wold05', watcher: 'Nightly cleanup', kind: 'all_fine', title: 'The cleanup finished at 02:06', why: 'It removed 1,204 old carts.', state: 'done', services: ['prod/shop/cronjob:nightly-cleanup'], at: hour(12.9) }),
}
export const watchersReply = (watchers, reports, limit = 10) => ok({ watchers, reports, limit })
export const ALL = { watchers: [W.checkout, W.orders, W.web, W.invoices, ...ENDED], reports: Object.values(R) }
export const watcherAgent = (x, o = {}) => agent({ id: x.agentId ?? `a-${x.id}`, jobId: x.jobId, title: `watch ${x.name}`, role: 'logs', repo: 'projects', cwd: HOME, model: 'claude-haiku-4-5', isWatcher: true, watcher: true, lane: null, state: 'done', cmd: 'Watching again.', since: x.startedAt, stateSince: min(2), ctx: 31_000, last: { who: 'agent', text: 'Watching again.' }, ...o })
export const withWatchers = (w, { watchers = ALL.watchers, reports = ALL.reports, change = {} } = {}) => {
  w.replies['GET /v1/watchers'] = watchersReply(watchers, reports)
  w.snapshot.agents = [...agents(), ...watchers.filter(x => x.state === 'running' && x.agentId).map(x => watcherAgent(x, change[x.id]))]
  w.snapshot.counts = counts(w.snapshot.agents)
}

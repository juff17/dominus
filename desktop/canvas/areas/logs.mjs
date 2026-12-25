import { min, hour, ok, fail, PENDING, go } from '../world.mjs'
import * as L from './logs-data.mjs'

const { WORKER, API, STAGING, sec } = L
const at = (...paths) => w => L.setLive(w, paths)
const wide = h => [232, 32, 1208, h]
const row = (t, text) => t.page.locator('.log-line').filter({ hasText: text }).first()
const pick = (t, text) => row(t, text).locator('.log-text').click({ position: { x: 12, y: 8 } })
const bar = (t, name) => t.page.getByRole('toolbar', { name: 'Selected lines' }).getByRole('button', { name }).click()
const menu = (t, name) => t.page.locator('.log-head').getByRole('button', { name }).first().click()
const inMenu = (t, name, o) => { const m = t.page.locator('.log-pop'); return m.getByRole('button', { name, ...o }).or(m.getByRole('menuitemradio', { name, ...o })).first().click() }
const filter = (t, text) => t.page.getByRole('textbox', { name: 'Filter these logs' }).fill(text)
const search = (lines, o = {}) => ok({ places: [], problems: [], total: lines.length, groups: [], lines, reach: lines[0]?.at ?? null, searched: { n: 3, of: 3 }, isCut: false, why: null, ...o })
const comments = list => w => { w.replies['GET /v1/logs/comments'] = ok({ comments: list }) }
const stream = (lines, status, o, ...more) => w => { w.logs = [...L.opened(lines, status, o), ...more] }
const chatOpen = w => { w.storage.local['dominus.logs.live'] = JSON.stringify({ paths: [WORKER], isSplit: false, isChatOpen: true }) }
const TOAST = { clip: '[data-testid=toast]' }
const pods = (st, groups, o) => w => { w.logs = L.opened(L.workerLines, st); w.replies['GET /v1/logs/status'] = L.detailsReply(st, groups, o) }
const toTop = async t => { await t.page.locator('.vlist').evaluate(el => el.scrollTo(0, 0)); await t.settle(250) }
const header = wide(90)
const lost = (problem, lines = L.workerLines) => w => { w.logs = L.opened(lines, lines.length ? L.workerStatus : null, { problem }) }
const pathTo = (path, change) => ({ 'GET /v1/logs/places': L.placesReply({ [path]: change }) })

const answered = L.commentOf('c7', L.trace, [['user', 'Did this order go through in the end?', min(6)], ['agent', 'Yes. Order 48211 was charged on the second try, at 15:03:01. Stripe answered in 611 ms that time.', min(5), 'tool']], 'answered')
const fromChat = L.commentOf('c8', [L.find('card declined')], [['user', 'Is this our bug?', min(3)], ['agent', 'No. The bank declined the card for insufficient funds, and the customer saw that message.', min(2), 'chat']], 'answered')
const slow = L.commentOf('c9', L.trace, [['user', 'Did this order go through in the end?', min(4)]], 'waiting')
const fresh = L.commentOf('c10', [L.find('card declined')], [['user', 'Did this customer pay another way?', sec(9)]], 'waiting')
const oldLines = L.build(WORKER, 'worker', [[9400, 'k2xaa', 'level=error msg="could not reach postgres" host=db-1 attempt=1'], [9398, 'k2xaa', 'level=error msg="could not reach postgres" host=db-1 attempt=2']])
const oldestLines = L.build(WORKER, 'worker', [[11200, 'p8mbb', 'level=info msg="config read" file=/etc/checkout/limits.yaml']])
const older = L.commentOf('c4', oldLines, [['user', 'Was this the database restart?', hour(2.5)], ['agent', 'Yes. db-1 restarted at 12:27 and was back 50 seconds later.', hour(2.49), 'tool']], 'answered')

const LONG = ['arn:aws:eks:eu-west-1:123456789012:cluster/shop-production-european-customers', 'orders-ledger-and-reconciliation-services', 'nightly-orders-ledger-reconciliation-retry-worker-for-late-exports']
const longPod = 'nightly-orders-ledger-reconciliation-retry-worker-fo-6c9f8d7b5c-zz9zz'
const longLines = L.build(LONG.map(encodeURIComponent), 'reconciliation-retry-worker', [
  [40, longPod, 'level=info msg="export picked up" file=ledger-2026-12-18.csv rows=48211'],
  [31, longPod, `level=warn msg="the bank sent lines in another order than the ledger, so each one is matched by its reference, its amount and its date, and the ones that match nothing are kept for a person to look at in the morning" unmatched=14 matched=48197 account=EU-LEDGER-0042 period=2026-12-18 attempt=3 next_attempt_in=900s`],
  [22, longPod, JSON.stringify({ level: 'error', msg: 'export rejected', request: { id: '7f2c9ae41b', url: 'https://ledger.acme.dev/v2/exports/2026-12-18/reconciliation/lines?region=eu-west-1&currency=EUR&include=unmatched,late,reversed&page=14&per_page=500', headers: { accept: 'application/json', 'x-tenant': 'acme-europe' } }, status: 422 })],
  [14, longPod, `checksum ${'a91f3c07d2'.repeat(26)} does not match`],
  [6, longPod, 'level=info msg="retry scheduled" in=900s'],
]).map(l => ({ ...l, short: 'zz9zz', container: 'reconciliation-retry-worker' }))
const longStatus = { ...L.workerStatus, say: '1 ready', total: 1, ready: 1, restarted: null }
const manyLines = L.build(['prod', 'shop', 'image-resizer'], 'resizer', Array.from({ length: 2100 }, (_, i) => [2200 - i, `image-resizer-9c8b7d6f5-${['x2vq8', 'x8d1f', 'xk0aa'][i % 3]}`, `level=info msg="image resized" id=${90000 + i} width=${[320, 640, 1280][i % 3]} ms=${30 + ((i * 11) % 90)}`])).map(l => ({ ...l, short: l.pod.split('-').at(-1) }))
const prevRun = L.build([...WORKER], 'worker', Array.from({ length: 30 }, (_, i) => [340 - i * 8, 'tq7zz', i === 29 ? 'level=error msg="worker killed" signal=9 reason=OOMKilled' : i === 28 ? 'level=warn msg="memory high" mem_mb=503 limit_mb=512' : i % 3 ? `level=info msg="item loaded" order=48190 item=${i * 17} mem_mb=${210 + i * 10}` : `heartbeat ok queue_depth=${12 - Math.floor(i / 4)}`]))

const F = { live: 'screens/logs/live.tsx', lines: 'screens/logs/lines.tsx', menus: 'screens/logs/menus.tsx', path: 'screens/logs/path.tsx', chat: 'screens/logs/chat.tsx', stream: 'screens/logs/stream.ts', virtual: 'screens/logs/virtual.tsx', pop: 'screens/logs/pop.tsx', css: 'logs.css' }

export default {
  id: 'logs', name: 'Logs: live', prefix: 'Logs', hash: go({ screen: 'logs' }), world: L.base,
  sections: [
    {
      id: 'start', title: 'Pick where to read', about: 'Logs opens here until a service is picked. Each step lists what is inside the last one.', code: [F.live, F.path],
      boards: [
        { id: 'Start', title: 'Nothing picked yet', when: 'You open Logs for the first time.' },
        { id: 'Start-Looking', title: 'Looking for places', when: 'Docker and kubectl have not answered yet.', crop: wide(230), replies: { 'GET /v1/logs/places': PENDING } },
        { id: 'Start-NoDocker', title: 'Docker missing', when: 'Docker is not installed, and kubectl is.', crop: wide(330), replies: pathTo('', { ...L.wheres, choices: [L.choice([], 'local', { sub: 'Docker isn’t installed', tone: 'off' }), ...L.wheres.choices.slice(1)] }) },
        { id: 'Start-NoKubectl', title: 'kubectl missing', when: 'kubectl is not installed, and Docker is.', crop: wide(280), replies: pathTo('', { ...L.wheres, problem: 'kubectl isn’t installed', choices: L.wheres.choices.slice(0, 1) }) },
        { id: 'Start-Missing', title: 'Docker and kubectl missing', when: 'Neither program is installed on this computer.', crop: wide(330), replies: { 'GET /v1/logs/places': L.placesReply({ '': { ...L.wheres, problem: 'kubectl isn’t installed', choices: [L.choice([], 'local', { sub: 'Docker isn’t installed', tone: 'off' })] } }) } },
        { id: 'Start-Namespace', title: 'A context picked, now a namespace', when: 'You picked prod. The chat bar for prod shows at the bottom.', world: at(['prod']) },
        { id: 'Start-Service', title: 'A namespace picked, now a service', when: 'You picked shop in prod.', crop: wide(440), world: at(['prod', 'shop']) },
        { id: 'Start-Docker', title: 'Docker projects', when: 'You picked local. A project can be read as a whole.', crop: wide(330), world: at(['local']) },
        { id: 'Start-Empty', title: 'An empty namespace', when: 'Nothing runs in the namespace you picked.', crop: wide(260), world: at(['staging', 'search']) },
        { id: 'Start-Unreachable', title: 'The context does not answer', when: 'You picked dev and its cluster did not answer in time.', crop: wide(280), world: at(['dev']), replies: { 'GET /v1/logs/places': L.placesReply({ dev: { choices: [], problem: 'dev isn’t answering' } }) } },
        { id: 'Start-Login', title: 'Not logged in to the context', when: 'kubectl has no valid login for the cluster you picked.', crop: wide(280), world: at(['prod']), replies: pathTo('prod', { choices: [], problem: 'Log in to prod again: You must be logged in to the server (Unauthorized)' }) },
      ],
    },
    {
      id: 'live', title: 'Live lines', about: 'New lines come in at the bottom, merged from every pod of the service. The dot and color show the level.', code: [F.live, F.lines, F.virtual, F.stream], world: at(WORKER),
      boards: [
        { id: 'Live', title: 'A service, live', when: 'You picked a service. It follows new lines, at every level.' },
        { id: 'Lines-Open', title: 'A stack trace opened', when: 'You clicked “6 more lines” under an error.', crop: [232, 340, 1208, 330], act: async t => { await t.page.getByRole('button', { name: /6 more lines/ }).click() } },
        { id: 'Lines-Hover', title: 'Line under the mouse, found by a watcher', when: 'The mouse is on a line that a watcher put in a report. The eye opens that watcher.', hover: true, crop: [232, 340, 1208, 180], world: w => L.withWatchers(w), act: async t => { await row(t, 'worker killed').hover({ position: { x: 700, y: 10 } }) } },
        { id: 'Lines-Long', title: 'Long names and wrapped lines', when: 'The path, the pod and the lines are all longer than their space.', world: w => { L.setLive(w, [LONG]); w.logs = L.opened(longLines, longStatus) } },
        { id: 'Looks', title: 'The ⋯ menu, with other looks picked', when: 'Wrapping, pod colors and restarts are off, and milliseconds are on.', world: w => { L.setLive(w, [LONG], { looks: { isWrapped: false, hasMs: true, hasColor: false, hasEvents: false } }); w.logs = L.opened([...longLines, ...L.workerLines].sort((a, b) => a.at - b.at), longStatus) }, act: t => menu(t, 'More') },
        { id: 'Paused', title: 'Paused: scrolled up', when: 'You scrolled up, so the view stays put while new lines come in.', act: async t => { await t.page.mouse.move(800, 500); await t.page.mouse.wheel(0, -620); await t.settle(300) } },
        { id: 'Earlier', title: 'Show older lines', when: 'You scrolled to the top of the lines it has.', crop: wide(260), act: async t => { await t.page.locator('.vlist').evaluate(el => el.scrollTo(0, 0)); await t.settle(300) } },
        { id: 'Earlier-Loading', title: 'Reading earlier lines', when: 'You clicked Show older lines.', crop: wide(150), replies: { 'GET /v1/logs/search': PENDING }, act: async t => { await toTop(t); await t.button('Show older lines').click() } },
        { id: 'Earlier-All', title: 'The first line there is', when: 'It loaded the oldest lines the cluster still has.', crop: wide(190), replies: { 'GET /v1/logs/search': search(oldLines) }, act: async t => { await toTop(t); await t.button('Show older lines').click(); await t.page.getByText('The logs start here').waitFor({ state: 'attached' }); await toTop(t) } },
        { id: 'Earlier-Failed', title: 'Too many earlier lines: toast', when: 'There were too many lines to read at once.', replies: { 'GET /v1/logs/search': fail(409, 'There are too many lines here to load at once: pick a time range instead') }, act: async t => { await t.page.locator('.vlist').evaluate(el => el.scrollTo(0, 0)); await t.settle(300); await t.button('Show older lines').click() } },
      ],
    },
    {
      id: 'path', title: 'Path menus', about: 'Each part of the path opens a menu to switch to something else at that level.', code: [F.path, F.pop, F.css], world: at(WORKER),
      boards: [
        { id: 'Path-Service', title: 'Service menu', when: 'You clicked the service in the path. Each row shows how many pods are ready.', act: async t => { await menu(t, /^Workload/) } },
        { id: 'Path-Where', title: 'Where menu', when: 'You clicked the first part of the path.', crop: wide(330), act: async t => { await menu(t, /^Where/) } },
        { id: 'Path-Namespace', title: 'Namespace menu', when: 'You clicked the namespace in the path.', crop: wide(270), act: t => menu(t, /^Namespace/) },
        { id: 'Path-Pod', title: 'Pod menu', when: 'You clicked “all pods” at the end of the path.', crop: wide(270), act: async t => { await menu(t, /^Pod:/) } },
        { id: 'Path-Container', title: 'Container menu', when: 'A pod is picked, and you clicked “all containers”.', crop: wide(230), world: w => { L.setLive(w, [[...WORKER, L.pod('p8mbb')]]) }, act: async t => { await menu(t, /^Container:/) } },
        { id: 'Path-Docker', title: 'Docker service menu', when: 'You are reading a whole Docker project and clicked “all services”.', crop: wide(290), world: w => { L.setLive(w, [['local', 'shop']]); w.logs = L.opened(L.localLines, { ...L.localStatus, place: 'local/shop', kind: 'project', say: '4 up', total: 4, ready: 4 }) }, act: async t => { await menu(t, /^Service:/) } },
        { id: 'Path-Replicas', title: 'Docker container menu', when: 'A Docker service runs twice, so one container can be picked.', crop: wide(250), world: w => { L.setLive(w, [L.DOCKER_WORKER]); w.logs = L.opened(L.dockerLines, L.dockerStatus) }, act: async t => { await menu(t, /^Container:/) } },
        { id: 'Path-Typed', title: 'A whole path typed', when: 'You typed a path by hand, to open something that is not in the list.', crop: wide(230), act: async t => { await menu(t, /^Where/); await t.page.locator('.log-pop input').fill('staging/shop/api') } },
        { id: 'Path-NoMatch', title: 'No service has that name', when: 'What you typed is in no row.', crop: wide(200), act: async t => { await menu(t, /^Workload/); await t.page.locator('.log-pop input').fill('payments') } },
        { id: 'Path-Looking', title: 'The menu is still looking', when: 'The cluster has not answered yet.', crop: wide(200), replies: { 'GET /v1/logs/places': PENDING }, act: async t => { await menu(t, /^Workload/) } },
        { id: 'Path-Error', title: 'The menu could not be read', when: 'The cluster did not answer in time.', crop: wide(200), replies: pathTo('prod/shop', { choices: [], problem: 'prod isn’t answering' }), act: async t => { await menu(t, /^Workload/) } },
      ],
    },
    {
      id: 'pods', title: 'Pods menu', about: 'The state of the service sits beside its path. It opens the pods, the ones with problems first.', code: [F.menus], world: at(WORKER),
      boards: [
        { id: 'Pods', title: 'Few pods, two of them crashing', when: 'Two of three pods crash and restart.', world: w => { w.logs = L.opened([...L.workerLines.filter(l => l.at < sec(50)), ...L.build(WORKER, 'worker', [[48, 'tq7zz', 'tq7zz restarted for the 6th time: Error, exit 1', { isEvent: true, isBad: true }], [46, 'tq7zz', 'level=error msg="could not read config" file=/etc/checkout/limits.yaml'], [40, 'p8mbb', 'p8mbb restarted for the 3rd time: OOMKilled, exit 137', { isEvent: true, isBad: true }], [33, 'k2xaa', 'heartbeat ok queue_depth=41'], [12, 'k2xaa', 'level=warn msg="queue is growing" depth=58']])], L.crashStatus); w.replies['GET /v1/logs/status'] = ok({ inside: null, details: { status: L.crashStatus, groups: L.groups.crash }, reach: null }) }, act: async t => { await menu(t, /^Pods/); await t.settle(200); await inMenu(t, /^Crashing/) } },
        { id: 'Pods-Rollout', title: 'A rollout on its way', when: 'A new version is replacing the old pods.', crop: wide(390), world: w => { w.logs = L.opened(L.workerLines, L.rolloutStatus); w.replies['GET /v1/logs/status'] = ok({ inside: null, details: { status: L.rolloutStatus, groups: L.groups.rollout }, reach: null }) }, act: async t => { await menu(t, /^Pods/); await t.settle(200); await inMenu(t, /^Ready/) } },
        { id: 'Pods-Many', title: '5,000 pods', when: 'The service has far more pods than it can follow at once.', world: w => { L.setLive(w, [['prod', 'shop', 'image-resizer']]); w.logs = L.opened(manyLines, L.manyStatus); w.replies['GET /v1/logs/status'] = ok({ inside: null, details: { status: L.manyStatus, groups: L.groups.many }, reach: null }) }, act: t => menu(t, /^Pods/) },
        { id: 'Pods-One', title: 'One pod picked', when: 'You picked a pod from this menu, so only its lines show.', crop: wide(330), world: w => { L.setLive(w, [[...WORKER, L.pod('tq7zz')]]) }, act: t => menu(t, /^Pods/) },
        { id: 'Pods-Find', title: 'Filter pods', when: 'You typed part of a pod’s name.', crop: wide(330), world: pods(L.workerStatus, L.groups.worker, { found: [{ ...L.groups.worker[0], count: 1, pods: [L.groups.worker[0].pods[0]] }] }), act: async t => { await menu(t, /^Pods/); await t.page.getByRole('searchbox', { name: 'Filter pods' }).or(t.page.locator('.log-pop input')).first().fill('tq7'); await t.settle(500) } },
        { id: 'Pods-NoMatch', title: 'No pod has that name', when: 'What you typed is in no pod’s name.', crop: wide(250), world: pods(L.workerStatus, L.groups.worker), act: async t => { await menu(t, /^Pods/); await t.page.locator('.log-pop input').first().fill('abc99'); await t.settle(500) } },
        { id: 'Pods-Docker', title: 'Docker containers', when: 'The service runs in Docker on this computer.', crop: wide(330), world: w => { L.setLive(w, [L.DOCKER_WORKER]); w.logs = L.opened(L.dockerLines, L.dockerStatus); w.replies['GET /v1/logs/status'] = L.detailsReply(L.dockerStatus, L.dockerGroups) }, act: t => menu(t, /^Pods/) },
        { id: 'Pods-Looking', title: 'Looking for the pods', when: 'The menu just opened.', crop: wide(220), replies: { 'GET /v1/logs/status': PENDING }, act: t => menu(t, /^Pods/) },
        { id: 'Pods-None', title: 'No pods right now', when: 'The service is scaled to 0.', crop: wide(220), world: pods(L.zeroStatus, []), act: t => menu(t, /^Pods/) },
        { id: 'Pods-Error', title: 'The pods could not be read', when: 'The cluster stopped answering while the menu was open.', crop: wide(220), replies: { 'GET /v1/logs/status': fail(409, 'prod isn’t answering') }, act: t => menu(t, /^Pods/) },
        { id: 'State-Finishing', title: 'State: rollout finishing', when: 'Every pod is replaced, and the last one is not ready yet.', crop: header, world: pods(L.finishingStatus, []) },
        { id: 'State-Stalled', title: 'State: rollout stalled', when: 'No pod became ready for three minutes or more.', crop: header, world: pods(L.stalledStatus, []) },
        { id: 'State-Down', title: 'State: no pod is ready', when: 'All three pods crash.', crop: header, world: pods(L.downStatus, []) },
        { id: 'State-Cronjob', title: 'State: a cronjob between runs', when: 'You are reading a job that runs at night.', crop: header, world: w => { L.setLive(w, [['prod', 'shop', 'cronjob:nightly-cleanup']]); w.logs = L.opened(L.workerLines.slice(0, 12), L.cronStatus) } },
        { id: 'State-Gone', title: 'State: the pod is gone', when: 'The pod you picked no longer exists. The menu offers the ones that do.', crop: wide(330), world: w => { L.setLive(w, [[...WORKER, L.pod('p8mbb')]]); w.logs = L.opened(L.workerLines.filter(l => l.short === 'p8mbb'), L.goneStatus); w.replies['GET /v1/logs/status'] = L.detailsReply(L.workerStatus, [{ ...L.groups.worker[0], count: 2, pods: L.groups.worker[0].pods.slice(0, 2) }]) }, act: t => menu(t, /^Pods/) },
      ],
    },
    {
      id: 'filter', title: 'Filter', about: 'Type text, a regex or a field with a value. The menu beside it holds the levels and every field in these lines.', code: [F.menus, F.lines, 'backend/core/logline.ts'], world: at(WORKER),
      boards: [
        { id: 'Filter', title: 'Filtered by text and a field', when: 'You typed a word and a field with a number. The word is marked in each line.', act: t => filter(t, 'order ms:>190') },
        { id: 'Filter-Fields', title: 'Levels and fields menu', when: 'Debug is off, and one field is opened down to its values.', crop: wide(640), act: async t => { await menu(t, /^Levels and fields/); await inMenu(t, 'Debug'); await inMenu(t, /^customer/); await inMenu(t, /^region/) } },
        { id: 'Filter-Levels', title: 'Only errors', when: 'You turned off every level but Error. The arrow turns green.', crop: wide(330), act: async t => { await menu(t, /^Levels and fields/); for (const l of ['Warn', 'Info', 'Debug']) await inMenu(t, l); await t.page.keyboard.press('Escape') } },
        { id: 'Filter-NoFields', title: 'Lines without fields', when: 'The lines are plain text, so there is nothing to pick.', crop: wide(240), world: w => { w.logs = L.opened(L.build(WORKER, 'worker', ['Starting the checkout worker', 'Connected to postgres', 'Waiting for orders', 'Order received', 'Order charged'].map((x, i) => [60 - i * 8, 'k2xaa', x])), { ...L.workerStatus, restarted: null }) }, act: t => menu(t, /^Levels and fields/) },
        { id: 'Filter-Bad', title: 'A regex that does not work', when: 'The regex is not finished. Every line shows until it is right.', crop: wide(170), act: t => filter(t, '/(order/') },
        { id: 'Filter-Slow', title: 'A regex that could run forever', when: 'The regex repeats a repeat, so it is refused.', crop: wide(170), act: t => filter(t, '/(order+)+x/') },
        { id: 'Filter-None', title: 'No line matches', when: 'Nothing in these lines fits the filter.', world: w => { w.logs = L.opened(L.workerLines.filter(l => l.kind !== 'event'), { ...L.workerStatus, restarted: null }) }, act: t => filter(t, 'order:99999') },
      ],
    },
    {
      id: 'time', title: 'Time', about: 'Follow new lines, or go back to a range or to the run before a restart.', code: [F.menus, F.stream], world: at(WORKER),
      boards: [
        { id: 'Time', title: 'Time menu, with your own range', when: 'A rollout is stuck and a pod restarted, so the menu offers both as starting points.', world: w => { w.logs = L.opened(L.workerLines, { ...L.stalledStatus, restarted: L.RESTARTED }) }, act: async t => { await menu(t, /^Time/); await t.page.getByText('Pick a time…').click() } },
        { id: 'Time-Docker', title: 'Time menu for Docker', when: 'Docker keeps one log, so there is no earlier run to go to.', crop: wide(260), world: w => { L.setLive(w, [L.LOCAL]); w.replies['GET /v1/logs/status'] = L.detailsReply(L.localStatus, []) }, act: t => menu(t, /^Time/) },
        { id: 'Time-Looking', title: 'How far back is not known yet', when: 'The menu just opened.', crop: wide(330), replies: { 'GET /v1/logs/status': PENDING }, act: t => menu(t, /^Time/) },
        { id: 'Time-Backwards', title: 'A range that ends before it starts', when: 'The end is earlier than the start, so Show is off.', crop: wide(480), act: async t => { await menu(t, /^Time/); await t.page.getByText('Pick a time…').click(); await t.page.getByLabel('To', { exact: true }).fill('2026-12-19T12:00') } },
        { id: 'Time-Own', title: 'Your own range', when: 'You picked a start and an end.', crop: wide(330), replies: { 'GET /v1/logs/search': search(L.workerLines.filter(l => l.at < sec(60))) }, act: async t => { await menu(t, /^Time/); await t.page.getByText('Pick a time…').click(); await t.page.getByLabel('To', { exact: true }).fill('2026-12-19T15:03'); await t.page.locator('.log-times').getByRole('button', { name: 'Show' }).click(); await t.settle(200) } },
        { id: 'Time-Range', title: 'The last hour, cut off', when: 'You picked Last hour, and there were more lines than it shows.', replies: { 'GET /v1/logs/search': search(L.hourLines, { total: 18432 }) }, act: async t => { await menu(t, /^Time/); await inMenu(t, /^Last hour/); await t.settle(200) } },
        { id: 'Time-Slow', title: 'Stopped reading halfway', when: 'There was too much to read in ten seconds.', crop: wide(170), replies: { 'GET /v1/logs/search': search(L.workerLines, { isCut: true, why: 'It stopped after 10 seconds, so lines after 2026-12-19T20:03:56.900Z were not all read' }) }, act: async t => { await menu(t, /^Time/); await inMenu(t, /^Last hour/); await t.settle(200) } },
        { id: 'Time-Part', title: 'One container could not be read', when: 'The others were read, so their lines show.', crop: wide(170), replies: { 'GET /v1/logs/search': search(L.workerLines, { isCut: true, why: 'One container could not be read: prod isn’t answering' }) }, act: async t => { await menu(t, /^Time/); await inMenu(t, /^Last hour/); await t.settle(200) } },
        { id: 'Time-Loading', title: 'Reading a range', when: 'You just picked Last hour.', crop: wide(440), replies: { 'GET /v1/logs/search': PENDING }, act: async t => { await menu(t, /^Time/); await inMenu(t, /^Last hour/) } },
        { id: 'Time-Previous', title: 'The run before a restart', when: 'You picked “Before tq7zz restarted”. It goes to that pod and stops following.', replies: { 'GET /v1/logs/search': search(prevRun) }, act: async t => { await menu(t, /^Time/); await inMenu(t, /^Before tq7zz/); await t.settle(300) } },
        { id: 'Time-NoRun', title: 'No earlier run to read', when: 'The cluster no longer has the run before the restart.', crop: wide(260), replies: { 'GET /v1/logs/search': fail(409, 'There is no earlier run to read: kubectl keeps only the one before the last restart') }, act: async t => { await menu(t, /^Time/); await inMenu(t, /^Before tq7zz/); await t.settle(300) } },
        { id: 'Time-None', title: 'No lines in this time', when: 'Nothing was logged in the last 15 minutes.', crop: wide(440), replies: { 'GET /v1/logs/search': search([]) }, act: async t => { await menu(t, /^Time/); await inMenu(t, /^Last 15/); await t.settle(200) } },
      ],
    },
    {
      id: 'split', title: 'Two services side by side', about: 'The split button puts a second service beside the first, on one clock.', code: [F.live, F.lines, F.css],
      boards: [
        { id: 'Split', title: 'Two services, one clock', when: 'You picked the API for the second half.', world: at(WORKER, API), act: async t => { const b = t.button('Follow new lines'); if (await b.count()) await b.click() } },
        { id: 'Split-Choose', title: 'Pick the second service', when: 'You clicked the split button.', world: at(WORKER), act: t => t.button('Open a second stream beside this one').click() },
        { id: 'Split-Elsewhere', title: 'Look somewhere else', when: 'You clicked “Look somewhere else” to leave this namespace.', crop: wide(400), world: at(WORKER, ['prod']) },
        { id: 'Split-Problem', title: 'One half cannot be read', when: 'The second cluster stopped answering. The bar names the service.', crop: wide(330), world: w => { L.setLive(w, [WORKER, STAGING]); w.logs = ({ place }) => place.startsWith('staging') ? L.opened(L.stagingLines, L.stagingStatus, { problem: 'staging isn’t answering' }) : L.opened(L.workerLines, L.workerStatus) } },
        { id: 'Split-Cut', title: 'Both halves cut off', when: 'You picked Last hour, and both services had more lines than it shows.', crop: wide(330), world: at(WORKER, API), replies: { 'GET /v1/logs/search': ({ query }) => query.get('place').endsWith('api') ? search(L.hourApi, { total: 9210 }) : search(L.hourLines, { total: 18432 }) }, act: async t => { await menu(t, /^Time/); await inMenu(t, /^Last hour/); await t.settle(400) } },
        { id: 'Split-None', title: 'No line matches in either half', when: 'The filter applies to both services.', crop: wide(480), world: w => { L.setLive(w, [WORKER, API]); w.logs = ({ place }) => place.endsWith('api') ? L.opened(L.apiLines, L.apiStatus) : L.opened(L.workerLines.filter(l => l.kind !== 'event'), L.workerStatus) }, act: t => filter(t, 'order:99999') },
      ],
    },
    {
      id: 'picked', title: 'Picked lines', about: 'Click a line to pick it, or hold Shift to pick up to it. The bar at the bottom says what you can do with them.', code: [F.live, F.lines], world: at(WORKER),
      boards: [
        { id: 'Picked', title: 'Lines picked', when: 'You picked an error with its stack trace and the line after it.', act: async t => { await pick(t, 'TimeoutError'); await pick(t, 'job retry') } },
        { id: 'Picked-Hidden', title: 'The picked line is filtered away', when: 'A filter hides the line you picked, so Watch for this is off.', act: async t => { await pick(t, 'worker killed'); await filter(t, 'heartbeat') } },
        { id: 'Picked-Copied', title: 'Copied: toast', when: 'You clicked Copy.', act: async t => { await pick(t, 'TimeoutError'); await bar(t, 'Copy') } },
        { id: 'Picked-Gone', title: 'Lines no longer in memory: toast', when: 'You clicked Ask after Dominus had let go of those lines.', replies: { 'POST /v1/logs/selections': fail(409, 'Those lines are no longer in memory') }, act: async t => { await pick(t, 'worker killed'); await bar(t, 'Ask') } },
        { id: 'Picked-Some', title: 'Some lines are gone: toast', when: 'Three of the lines you picked were let go.', ...TOAST, replies: { 'POST /v1/logs/selections': fail(409, '3 of those lines are no longer in memory') }, act: async t => { await pick(t, 'TimeoutError'); await bar(t, 'Ask') } },
        { id: 'Picked-TooMany', title: 'More than 2,000 picked: toast', when: 'You picked 2,100 lines and clicked Ask. The button waits while they are saved.', replies: { 'POST /v1/logs/selections': PENDING }, world: w => { L.setLive(w, [['prod', 'shop', 'image-resizer']]); w.logs = L.opened(manyLines, L.manyStatus) }, act: async t => { const go = y => t.page.locator('.vlist').evaluate((el, y) => el.scrollTo(0, y), y); await go(0); await t.settle(300); await t.page.locator('.log-line .log-text').first().click(); await go(1e6); await t.settle(300); await t.page.locator('.log-line .log-text').last().click({ modifiers: ['Shift'] }); await bar(t, 'Ask') } },
      ],
    },
    {
      id: 'comments', title: 'Comments', about: 'A comment sits under the lines it is about. The chat for that environment answers it there.', code: [F.lines, F.live, 'backend/services/logs/chat.ts'], world: w => { L.setLive(w, [WORKER]); L.withChat(w) },
      boards: [
        { id: 'Comment-Write', title: 'Writing a comment', when: 'You picked an error and clicked Comment.', act: async t => { await pick(t, 'TimeoutError'); await bar(t, 'Comment'); await t.page.getByRole('textbox', { name: 'Comment on these lines' }).fill('Did this order go through in the end?') } },
        { id: 'Comment-Answered', title: 'Two comments, both answered', when: 'One answer came back here. The other was read from the chat.', world: comments([answered, fromChat]) },
        { id: 'Comment-Reply', title: 'Writing a reply', when: 'You clicked Reply under an answer.', crop: [232, 330, 1208, 330], world: comments([answered]), act: async t => { await t.button('Reply').click(); await t.page.getByRole('textbox', { name: 'Reply' }).fill('Was the customer charged twice?') } },
        { id: 'Comment-Slow', title: 'No answer yet', when: 'More than half a minute went by without an answer.', crop: [232, 380, 1208, 240], world: comments([slow]) },
        { id: 'Comment-Older', title: 'Comments on lines not shown', when: 'A comment is on lines that are older than the ones on screen.', world: comments([older]), act: t => t.button('1 comment on other lines').click() },
        { id: 'Comment-Olders', title: 'Several comments on other lines', when: 'More than one comment is on lines that do not show.', crop: wide(560), world: comments([older, L.commentOf('c5', oldestLines, [['user', 'Why did it read the config so often?', hour(2)], ['agent', 'It read it again after each restart. That was six times in ten minutes.', hour(1.99), 'tool']], 'answered')]), act: t => t.button('2 comments on other lines').click() },
        { id: 'Comment-Elsewhere', title: 'Saved for another chat: toast', when: 'You commented on a staging line while the first service was in prod.', world: at(WORKER, STAGING), replies: { 'POST /v1/logs/comments': L.created({ typed: '[comment c11] Is the migration missing?' }) }, act: async t => { await pick(t, 'no such column'); await bar(t, 'Comment'); const box = t.page.getByRole('textbox', { name: 'Comment on these lines' }); await box.fill('Is the migration missing?'); await box.press('Enter') } },
        { id: 'Comment-Gone', title: 'Comment not saved: toast', when: 'The picked lines were cleared away while you wrote.', replies: { 'POST /v1/logs/comments': fail(409, 'Those lines are no longer saved: pick them again') }, act: async t => { await pick(t, 'TimeoutError'); await bar(t, 'Comment'); const box = t.page.getByRole('textbox', { name: 'Comment on these lines' }); await box.fill('Did this order go through in the end?'); await box.press('Enter') } },
        { id: 'Comment-Cleared', title: 'The comment is gone: toast', when: 'You replied to a comment, or resolved one, that was already cleared away.', ...TOAST, world: comments([answered]), replies: { 'PATCH /v1/logs/comments/*': fail(404, 'That comment is gone') }, act: t => t.button('Resolve').click() },
      ],
    },
    {
      id: 'chat', title: 'Chat about the logs', about: 'Each environment has one agent that answers questions about its logs. It only reads.', code: [F.chat, 'screens/session.tsx', 'backend/services/logs/chat.ts'], world: w => { L.withChat(w); chatOpen(w) },
      boards: [
        { id: 'Chat', title: 'The chat open, a comment waiting', when: 'You sent a comment. It was typed into the chat and the agent is reading.', world: w => { L.withChat(w, { state: 'working', cmd: 'search_logs(prod/shop/checkout-worker)' }); chatOpen(w); comments([fresh])(w); w.pty = `${L.CHAT_TEXT.split('\n').slice(0, -2).join('\n')}\n\x1b[48;5;237m> ${fresh.typed} \x1b[0m\n\n\x1b[38;5;173m✻\x1b[0m Reading the logs… \x1b[2m(6s)\x1b[0m\n> ` } },
        { id: 'Chat-None', title: 'No chat yet', when: 'You opened the bar before the first question.', world: w => { w.replies['GET /v1/logs/chats'] = ok({ chats: [] }) } },
        { id: 'Chat-Starting', title: 'Starting, a comment in line', when: 'Your comment started the chat. It is typed in once the agent is up.', world: w => { w.replies['GET /v1/logs/chats'] = ok({ chats: [] }); w.replies['POST /v1/logs/chats'] = ok({ isOk: true, message: '', jobId: 'job-new' }); w.replies['POST /v1/logs/comments'] = L.created({ typed: fresh.typed }) }, act: async t => { await pick(t, 'card declined'); await bar(t, 'Comment'); const box = t.page.getByRole('textbox', { name: 'Comment on these lines' }); await box.fill('Did this customer pay another way?'); await box.press('Enter'); await t.settle(200); t.reply('GET /v1/logs/comments', ok({ comments: [fresh] })); t.w.snapshot.revs = { '/v1/logs/comments': '2' }; await t.snapshot() } },
        { id: 'Chat-Stopped', title: 'Stopped, a comment waiting', when: 'The agent was stopped after you sent a comment.', world: w => { L.withChat(w, { isStopped: true, state: 'idle' }); comments([fresh])(w) } },
        { id: 'Chat-Left', title: 'You left the chat', when: 'You left the agent from inside its terminal. It keeps running.', world: w => { w.ptyExit = 0 }, wait: 700 },
        { id: 'Chat-Elsewhere', title: 'The chat is open in another window', when: 'You popped Logs out, and its chat shows there.', world: w => { w.win.list = [{ id: 1, address: null }, { id: 2, address: { kind: 'page', page: 'logs' } }]; w.win.holders = [{ agentId: 'a-logs-prod', win: 2, isShown: true }] } },
        { id: 'Chat-End', title: 'End the chat: question', when: 'You clicked the stop button in the chat’s header.', act: t => t.button('Stop prod logs').click() },
        { id: 'Chat-EndBusy', title: 'End a chat that is working: question', when: 'The agent is in the middle of an answer.', clip: '[role=alertdialog]', world: w => { L.withChat(w, { state: 'working', cmd: 'search_logs(prod/shop/checkout-worker)' }) }, act: t => t.button('Stop prod logs').click() },
        { id: 'Chat-Ended', title: 'Ended: toast', when: 'You confirmed.', ...TOAST, replies: { 'POST /v1/agents/*/close': ok({ isOk: true, tone: 'ok', message: 'Stopped prod logs; claude attach job-logs-prod resumes it' }) }, act: async t => { await t.button('Stop prod logs').click(); await t.page.getByRole('alertdialog').getByRole('button', { name: 'Stop' }).click(); await t.page.getByTestId('toast').waitFor() } },
        { id: 'Chat-Failed', title: 'The chat did not start: toast', when: 'Claude does not trust the folder the chat starts in.', world: w => { w.replies['GET /v1/logs/chats'] = ok({ chats: [] }) }, replies: { 'POST /v1/logs/chats': ok({ isOk: false, message: 'Claude doesn’t trust ~/projects yet. Trust it on the Board to start prod logs' }) }, act: t => t.button('Start the chat').click() },
        { id: 'Chat-NoClaude', title: 'Claude could not start: toast', when: 'The claude command was not found.', ...TOAST, world: w => { w.replies['GET /v1/logs/chats'] = ok({ chats: [] }) }, replies: { 'POST /v1/logs/chats': ok({ isOk: false, message: 'Couldn’t start claude: spawn claude ENOENT' }) }, act: t => t.button('Start the chat').click() },
        { id: 'Chat-NoRestart', title: 'It did not restart: toast', when: 'You clicked Restart the chat and its old session was gone.', ...TOAST, world: w => { L.withChat(w, { isStopped: true, state: 'idle' }) }, replies: { 'POST /v1/logs/chats': ok({ isOk: false, message: 'Couldn’t restart prod logs: No job found with id job-logs-prod' }) }, act: t => t.button('Restart the chat').click() },
      ],
    },
    {
      id: 'watch', title: 'Watch for something', about: 'Add a watcher starts an agent that reads these logs in the background and reports what it finds.', code: [F.menus, F.live], world: at(WORKER),
      boards: [
        { id: 'Watch', title: 'Watch box', when: 'You clicked Add a watcher while reading one service.', act: t => t.button('Add a watcher', { exact: true }).click() },
        { id: 'Watch-Anywhere', title: 'Watch box with no service picked', when: 'You clicked Add a watcher before picking where to read.', crop: wide(260), world: at([]), act: t => t.button('Add a watcher', { exact: true }).click() },
        { id: 'Watch-Picked', title: 'Watch for the picked lines', when: 'You picked a line and clicked “Watch for this”.', act: async t => { await pick(t, 'worker killed'); await bar(t, 'Watch for this') }, crop: wide(260) },
        { id: 'Watch-Starting', title: 'Starting the watcher', when: 'You clicked Add watcher and its agent is on the way up.', crop: wide(260), replies: { 'POST /v1/watchers': PENDING }, act: async t => { await t.button('Add a watcher', { exact: true }).click(); await t.page.getByRole('textbox', { name: 'What should I watch?' }).fill('Tell me if checkouts start to fail.'); await t.button('Add watcher', { exact: true }).click() } },
        { id: 'Watch-Gone', title: 'The picked lines are gone: toast', when: 'The lines were cleared away before you clicked Add watcher.', ...TOAST, replies: { 'POST /v1/watchers': fail(409, 'Those lines are no longer saved: pick them again') }, act: async t => { await pick(t, 'worker killed'); await bar(t, 'Watch for this'); await t.button('Add watcher', { exact: true }).click(); await t.page.getByTestId('toast').waitFor() } },
      ],
    },
    {
      id: 'trouble', title: 'Nothing to show, or it went wrong', about: 'What the same screen says when it has no lines, or cannot read them.', code: [F.live, F.stream, 'backend/services/logs/kube.ts'], world: at(WORKER),
      boards: [
        { id: 'Loading', title: 'Reading the logs', when: 'You just opened a service.', world: w => { w.logs = [] } },
        { id: 'Empty', title: 'Nothing logged yet', when: 'The service runs and has not written a line.', crop: wide(440), world: w => { w.logs = L.opened([], { ...L.workerStatus, restarted: null }) } },
        { id: 'Lost', title: 'Lost the connection', when: 'The stream from Dominus broke. It tries again by itself.', crop: wide(260), world: stream(L.workerLines, L.workerStatus, {}, { type: 'connection', data: { isUp: false } }) },
        { id: 'Login', title: 'Your login ran out', when: 'kubectl is no longer logged in to the cluster.', crop: wide(150), world: lost('Log in to prod again: You must be logged in to the server (Unauthorized)') },
        { id: 'No-Docker', title: 'Docker stopped answering', when: 'You are reading a Docker service and Docker hangs.', crop: wide(200), world: w => { L.setLive(w, [L.LOCAL]); w.logs = L.opened(L.localLines, L.localStatus, { problem: 'Docker isn’t answering' }) } },
        { id: 'No-Workload', title: 'The service does not exist', when: 'It was removed, or its name was typed wrong. There are no lines to keep.', crop: wide(150), world: lost('prod has no workload checkout-worker in shop', []) },
        { id: 'Not-Allowed', title: 'A context that is not allowed', when: 'Settings lists the contexts Dominus may read, and prod is not one of them.', crop: wide(150), world: lost('prod isn’t one of the kubectl contexts Dominus may read', []) },
        { id: 'Stream-Failed', title: 'Dominus stopped reading', when: 'The reader itself broke.', crop: wide(150), world: lost('Dominus stopped reading this: open it again', []) },
        { id: 'Refused', title: 'A path that cannot be right', when: 'You typed a name that Kubernetes does not allow.', world: w => { L.setLive(w, [['prod', 'Shop_EU', 'api']]); w.logs = [{ type: 'connection', data: { isUp: false, status: 422, err: '422 Shop_EU is not a Kubernetes name' } }] } },
        { id: 'Too-Many', title: 'Too many logs open', when: 'Six logs are already open in this window.', crop: wide(150), world: w => { w.logs = [{ type: 'connection', data: { isUp: false, status: 429, err: 'Too many logs are open at once. Close one first' } }] } },
        { id: 'Line-Gone', title: 'A line that is gone: toast', when: 'You clicked Open in Logs on a report, and its line is no longer kept.', world: w => { L.withWatchers(w, { reports: [{ ...L.R.memory, lines: [{ ...L.find('worker killed'), ref: 'Lgone0000' }] }] }) }, hash: go({ screen: 'logs', tab: 'watchers' }), replies: { 'GET /v1/logs/search': search(L.workerLines) }, act: async t => { await t.button('Open in Logs').click(); await t.page.getByTestId('toast').waitFor() } },
      ],
    },
    {
      id: 'narrow', title: 'Narrow windows', about: 'In a small window the labels shorten first, then the middle of the path folds away.', code: [F.css, F.path],
      boards: [
        { id: 'Narrow', title: 'A service in a narrow window', when: 'The window is 1100 pixels wide, with lines picked.', size: [1100, 760], world: at(WORKER), act: async t => { await pick(t, 'TimeoutError') } },
        { id: 'Narrow-Path', title: 'The folded middle of a path', when: 'The path is too long, so its middle sits behind the dots.', size: [960, 700], isShut: true, world: w => { L.setLive(w, [LONG]); w.logs = L.opened(longLines, longStatus) }, act: t => t.button(/^Levels in between/).click() },
        { id: 'Narrow-Split', title: 'Two services in a narrow window', when: 'Both halves keep their place and lines wrap more.', size: [1000, 720], isShut: true, world: at(WORKER, API) },
      ],
    },
  ],
}

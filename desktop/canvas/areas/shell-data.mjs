import { HOME, NOW, agent, counts, day, ghPr, glPr, hour, min, ok, sample } from '../world.mjs'

const work = (o = {}) => ({ repo: 'api', forge: 'gh', mr: null, ticket: '', branch: '', base: 'main', worktree: '', agent: '', ...o })
export const proposal = o => ({ status: 'pending', at: min(4), preview: '', agentId: null, isRunning: false, isEditable: false, isOnApprovals: true, canAlways: true, result: null, headline: null, work: work(), ...o })
export const proposals = () => [
  proposal({ id: 'p-push', kind: 'push', title: 'Push 2 commits to worktree-login-cookie-path', agentId: 'a-login', work: work({ branch: 'worktree-login-cookie-path', agent: 'Login cookie path' }) }),
  proposal({ id: 'p-reply', kind: 'reply', title: 'Reply to amy on #231', agentId: 'a-mon-231', at: min(9), work: work({ branch: 'ENG-412-retry-checkouts', agent: 'monitor #231' }) }),
]
export const note = o => ({ file: 'n1', title: 'The docs build needs Node 22', message: 'CI still uses Node 20, so the webhook page builds only on your machine.', session: 's', at: min(30), agentId: 'a-docs', ...o })

const todo = o => ({ category: 'bug', type: null, note: '', by: 'you', createdAt: hour(5), doneAt: null, root: `${HOME}/api`, repo: 'api', branch: null, filing: null, filingError: null, filingStartedAt: null, handoff: null, images: [], origin: { cwd: null, worktree: null, pane: null, paneServer: null, session: null, agentId: null }, ...o })
export const todos = () => [
  todo({ id: 't1', title: 'Look into the slow export', note: 'Only on big accounts', type: 'research', root: `${HOME}/web`, repo: 'web' }),
  todo({ id: 't2', title: 'Alert when the checkout queue backs up', category: 'feature', by: 'claude', createdAt: hour(2) }),
  todo({ id: 't3', title: 'Write the release notes', category: 'docs', createdAt: day(1), root: `${HOME}/docs`, repo: 'docs' }),
]
export const todoList = list => ok({ ...sample('todos'), todos: list })

const columns = [
  { id: 'c1', name: 'To do', phase: 'todo' },
  { id: 'c2', name: 'In progress', phase: 'doing' },
  { id: 'c3', name: 'In review', phase: 'doing' },
  { id: 'c4', name: 'Done', phase: 'done' },
]
const ticket = (key, title, column, type, assignee, o = {}) => ({ key, title, url: `https://acme.atlassian.net/browse/${key}`, column, type, priority: 'Medium', updated: new Date(hour(6)).toISOString(), ...(assignee ? { assignee: { id: assignee, name: assignee } } : {}), lane: assignee ? 'mine' : 'unassigned', isMoving: false, startFailed: null, agents: { work: null, review: null, test: null }, ...o })
export const tickets = () => [
  ticket('ENG-420', 'Checkout totals drop the gift card', 'c1', 'Bug', ''),
  ticket('ENG-417', 'Show the failed charge on the order page', 'c1', 'Story', ''),
  ticket('ENG-421', 'Clean up the old checkout flags', 'c1', 'Task', ''),
  ticket('ENG-412', 'Retry failed checkouts', 'c2', 'Story', 'dev'),
  ticket('ENG-415', 'Rate limit the public API', 'c1', 'Story', 'dev'),
  ticket('ENG-401', 'Sign webhooks with a rotating key', 'c2', 'Story', 'dev'),
  ticket('ENG-409', 'Move the export to a background job', 'c3', 'Task', 'dev'),
  ticket('ENG-403', 'Show the plan on every invoice', 'c3', 'Story', 'dev'),
  ticket('ENG-388', 'Document the webhook events', 'c4', 'Task', 'dev'),
]
export const ticketList = list => {
  const s = sample('tickets')
  return ok({ ...s, setup: { ...s.setup, boardName: 'Payments', check: { state: 'ok', name: 'Payments' } }, fetch: { state: 'idle' }, fetchedAt: min(2), me: { id: 'dev', name: 'dev' }, board: { id: '42', name: 'Payments', sprint: { name: 'Sprint 31', ends: new Date(NOW + 5 * 86_400_000).toISOString() }, columns }, tickets: list })
}

const watcher = o => ({ id: 'w1', jobId: 'job-w1', agentId: null, prompt: 'Tell me when checkout starts to fail', place: 'local/api', name: 'Checkout errors', reads: ['local/api'], wakeSays: ['error'], quietAbout: '', doing: 'Reading api', until: null, startedAt: hour(3), endedAt: null, state: 'running', why: '', mood: 'calm', say: 'All quiet', problems: [], newest: null, ...o })
export const watchers = () => [watcher({}), watcher({ id: 'w2', jobId: 'job-w2', name: 'Slow queries', prompt: 'Watch for slow queries', place: 'local/billing', reads: ['local/billing'] })]
export const report = o => ({ id: 'r1', watcherId: 'w1', watcher: 'Checkout errors', kind: 'needs_you', title: 'Checkouts time out on the payment call', why: 'Nine calls in ten minutes took over 30 s.', next: 'Look at the payment client timeout.', services: ['api'], lines: [], sameAs: null, updates: [], state: 'open', isSeen: false, at: min(12), ...o })

export const stoppedAgents = () => [
  agent({ id: 'a-flaky', title: 'Flaky checkout test', repo: 'api', branch: 'worktree-flaky-checkout-test', state: 'idle', isStopped: true, where: 'stopped', cmd: 'Found it: the clock is not frozen.', prompt: 'Find out why the checkout test fails one time in ten', stateSince: hour(7), since: hour(9) }),
  agent({ id: 'a-seed', title: 'Seed data for billing', repo: 'billing', branch: 'worktree-seed-data', state: 'idle', isStopped: true, where: 'stopped', cmd: 'The seed script covers every plan.', prompt: 'Write seed data for every plan', stateSince: hour(8), since: hour(10) }),
  agent({ id: 'a-cache', title: 'Cache the product list', repo: 'web', branch: 'worktree-cache-product-list', state: 'idle', isStopped: true, where: 'stopped', cmd: '', prompt: 'Cache the product list for five minutes', stateSince: hour(11), since: hour(12) }),
]

export const recount = (w, extra = {}) => {
  const s = w.snapshot
  s.counts = counts(s.agents, { proposals: s.proposals.filter(p => p.isOnApprovals).length, notes: s.notes.length, ...extra })
}
export const addStopped = (w, n = 3) => {
  w.snapshot.agents.push(...stoppedAgents().slice(0, n))
  recount(w)
}

export function busy(w) {
  w.snapshot.proposals = proposals()
  w.snapshot.notes = [note()]
  recount(w)
  w.replies['GET /v1/todos'] = todoList(todos())
  w.replies['GET /v1/tickets'] = ticketList(tickets())
  w.replies['GET /v1/watchers'] = ok({ watchers: watchers(), reports: [], limit: 10 })
  w.replies['GET /v1/tickets/drafts'] = ok({ drafts: [], unseen: 1 })
  terminals(w)
}
export function quiet(w) {
  w.snapshot.agents = []
  w.snapshot.proposals = []
  w.snapshot.notes = []
  recount(w)
}

const C = { dim: '\x1b[2m', off: '\x1b[0m', bold: '\x1b[1m', cyan: '\x1b[36m', green: '\x1b[32m', yellow: '\x1b[33m', blue: '\x1b[34m', gray: '\x1b[90m', red: '\x1b[31m' }
const promptBox = `> \n\n${C.dim}  ? for shortcuts${C.off}`
export const claudeScreen = `${C.cyan}${C.bold}Claude Code${C.off}
${C.dim}~/projects/web/.claude/worktrees/streaming-tokenizer${C.off}

> Refactor the parser into a streaming tokenizer

${C.green}●${C.off} I'll read the parser first, then split the
  string states out of the main loop.

${C.green}●${C.off} ${C.bold}Read${C.off}(src/parse/tokenizer.ts)
  ${C.dim}⎿  Read 214 lines${C.off}

${C.green}●${C.off} ${C.bold}Update${C.off}(src/parse/states.ts)
  ${C.dim}⎿  Added 38 lines, removed 12 lines${C.off}

${C.yellow}✻${C.off} ${C.yellow}Moving the string states…${C.off} ${C.dim}(1m 12s)${C.off}

${promptBox}`
const tail = `\n\n> \n\n${C.dim}  ? for shortcuts${C.off}`
const said = (folder, asked, ...lines) => `${C.cyan}${C.bold}Claude Code${C.off}\n${C.dim}~/projects/${folder}${C.off}\n\n> ${asked}\n\n${lines.join('\n\n')}${tail}`
const dot = `${C.green}●${C.off}`
const screens = {
  'a-parser': claudeScreen,
  'a-checkout': `${C.cyan}${C.bold}Claude Code${C.off}\n${C.dim}~/projects/api${C.off}\n\n${dot} The retry is in place. I need to run the\n  checkout tests before I commit.\n\n${C.yellow}Bash command${C.off}\n\n  npm test -- checkout\n\nDo you want to proceed?\n${C.cyan}❯ 1. Yes${C.off}\n  2. No, and tell Claude what to do`,
  'a-docs': said('docs', 'Write the webhook docs', `${dot} The webhook page is written, with one\n  example for each event.`),
  'a-infra': said('infra', 'Wait until the freeze ends.', `${dot} I'll wait. Tell me when it ends.`),
  'a-mon-231': said('api', 'Watch api #231', `${dot} The pipeline is running. Nothing needs you.`),
}
const stopped = said('api', 'Find out why the checkout test fails', `${dot} Found it: the clock is not frozen.`)
export const shellPrompt = where => `${C.green}dev@desk${C.off}:${C.blue}${where}${C.off}$ `
export const shellScreen = `${shellPrompt('~/projects/web')}git status --short
 ${C.green}M${C.off} src/parse/states.ts
 ${C.green}M${C.off} src/parse/tokenizer.ts
${C.red}??${C.off} src/parse/stream.ts
${shellPrompt('~/projects/web')}`
export function terminals(w) {
  w.replies['GET /v1/agents/*/terminal'] = ({ path }) => ok({ argv: ['dominus-attach', path.split('/')[3]], cwd: `${HOME}/web` })
  w.replies['GET /v1/agents/*/shell'] = ok({ argv: ['dominus-term', 'job-a', `${HOME}/web`, 'desk-shell-1'], cwd: `${HOME}/web` })
  w.pty = ({ argv }) => (argv[0] === 'dominus-term' ? shellScreen : argv[0] === 'dominus-attach' ? (screens[argv[1]] ?? stopped) : argv.length ? null : shellPrompt('~'))
}
const reads = ['snapshot', 'todos', 'watchers', 'tickets', 'tickets/drafts', 'settings', 'prs', 'monitors', 'pipelines', 'hub', 'diagrams', 'history']
export const unanswered = reply => Object.fromEntries(reads.map(r => [`GET /v1/${r}`, reply]))
export { ghPr, glPr }
export const proposalDetail = (p, o = {}) => ({ ...p, pr: null, body: null, briefing: null, thread: null, comment: null, context: null, alwaysPlaces: [], push: null, open: null, job: null, notice: null, onto: null, images: [], ...o })

const statesDiff = `diff --git a/src/parse/states.ts b/src/parse/states.ts
--- a/src/parse/states.ts
+++ b/src/parse/states.ts
@@ -1,9 +1,14 @@
 import type { State } from './types'

-export function next(state: State, char: string) {
-  if (state === 'string') return char === '"' ? 'text' : 'string'
-  return char === '"' ? 'string' : 'text'
-}
+const STRING = { '"': 'text', '\\\\': 'escape' } as const
+const TEXT = { '"': 'string' } as const
+
+export function next(state: State, char: string): State {
+  if (state === 'escape') return 'string'
+  const table = state === 'string' ? STRING : TEXT
+  return table[char] ?? state
+}

 export const START: State = 'text'
`
const streamDiff = `diff --git a/src/parse/stream.ts b/src/parse/stream.ts
new file mode 100644
--- /dev/null
+++ b/src/parse/stream.ts
@@ -0,0 +1,7 @@
+import { START, next } from './states'
+
+export async function* tokens(chunks: AsyncIterable<string>) {
+  let state = START
+  for await (const chunk of chunks) for (const char of chunk) state = next(state, char)
+  yield { state }
+}
`
export function changes(w) {
  w.replies['GET /v1/agents/*/changes'] = ok({ root: `${HOME}/web`, branch: 'worktree-streaming-tokenizer', main: 'origin/main', base: 'work', files: [{ path: 'src/parse/states.ts', status: 'M', add: 8, del: 4, viewed: false }, { path: 'src/parse/stream.ts', status: 'A', add: 7, del: 0, viewed: false }], counts: { work: 2, branch: 2 }, commits: [] })
  w.replies['GET /v1/agents/*/changes/diff'] = ({ query }) => ok({ path: query.get('path'), diff: query.get('path').endsWith('stream.ts') ? streamDiff : statesDiff, isCut: false })
}
const drawn = [{ id: 'flow', title: 'How a chunk becomes tokens', width: 640, height: 320, kind: 'mermaid', path: '/home/dev/.local/state/diagrams/flow.png' }, { id: 'states', title: 'States of the tokenizer', width: 640, height: 320, kind: 'mermaid', path: '/home/dev/.local/state/diagrams/states.png' }]
export function diagrams(w) {
  w.replies['GET /v1/agents/*/diagrams'] = ok({ diagrams: drawn })
  w.replies['GET /v1/diagrams'] = ok({ sessions: [{ id: 'a-parser', title: 'Streaming tokenizer', isOpen: true, isInHistory: false, diagrams: drawn }] })
  w.replies['GET /v1/agents/*/diagrams/*/source'] = ok({ kind: 'mermaid', source: 'flowchart LR\n  A[Text state] -->|quote| B[String state]\n  B -->|backslash| C[Escape state]\n  C --> B\n  B -->|quote| A' })
}
export function running(w) {
  w.replies['GET /v1/monitors'] = ok({ monitors: [{ key: 'a-mon-231:b1', agentId: 'a-mon-231', kind: 'pr', group: 'watching', state: 'watching', title: 'monitor #231', target: 'api #231', url: 'https://github.com/acme/api/pull/231', forge: 'gh', startedAt: hour(1), lastEvent: { line: 'unit is running, 7 of 12 jobs done', tag: 'PIPELINE', at: min(6) }, ended: null, waits: [], handed: [], standIn: null }] })
}
export function openable(w) {
  w.replies['POST /v1/tickets/refresh'] = ok({ isOk: true, message: '' })
  w.replies['PUT /v1/logs/chats/*/view'] = { status: 204, type: '', body: null }
  for (const p of w.snapshot.proposals) w.replies[`GET /v1/proposals/${p.id}`] = ok(proposalDetail(p))
}
export const drawsPicture = async t => {
  const cdp = await t.page.context().newCDPSession(t.page)
  await cdp.send('Page.setBypassCSP', { enabled: true })
  await t.page.reload()
  await t.page.locator('[data-testid=diagram-image]').waitFor()
  await t.settle(300)
}

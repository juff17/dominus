import { min, hour, day, HOME, agent, agents, counts, monitorRow, ghPr, glPr } from '../world.mjs'

export const use = (w, list, extra) => {
  w.snapshot.agents = list
  w.snapshot.counts = counts(list, extra)
}
export const stopped = o => agent({ state: 'idle', isStopped: true, lane: 'idle', ctx: 0, model: '', cmd: 'stopped, with no process', where: 'stopped', ...o })
export const outOf = job => Array.from(`backgrounded · ${job}   claude agents             list sessions`).slice(0, 60).join('')
export const started = (name, job) => `Started ${name} in the background ${outOf(job)}`

export const PR_MONITOR = 'PR #231 pipeline, rebase state, comments'
export const failedLine = '[failed] lint id=88120 https://github.com/acme/api/actions/runs/7712/job/88120'
export const prMonitor = (over = {}, own = {}) =>
  agent({ id: 'a-mon-231', title: 'monitor #231', repo: 'api', role: 'monitor', isWatcher: true, watcher: true, monitor: true, state: 'done', cmd: 'Watching the pipeline.', prompt: '/dominus:pr-babysit https://github.com/acme/api/pull/231', stateSince: min(6), since: min(44), model: 'claude-sonnet-5-5', last: { who: 'agent', text: 'The pipeline is running. Nothing needs you.' }, monitors: [monitorRow({ key: 'a-mon-231:b1', description: PR_MONITOR, startedAt: min(44), ...over })], ...own })
export const logMonitor = (over = {}, own = {}) =>
  agent({ id: 'a-mon-logs', title: 'monitor checkout errors', repo: 'api', role: 'monitor', isWatcher: true, watcher: true, monitor: true, state: 'idle', cmd: 'Watching the checkout logs.', prompt: '/dominus:log-watcher watch checkout', stateSince: hour(1), since: hour(2), ctx: 33_000, model: 'claude-haiku-5-5', last: { who: 'agent', text: 'Two timeouts since noon, both retried.' }, monitors: [monitorRow({ key: 'a-mon-logs:b4', kind: 'log-watcher', description: 'checkout errors in staging', startedAt: hour(2), event: { line: '[error] checkout-7d9f: TimeoutError: payment gateway took 30 s', tag: 'error', at: min(19) }, ...over })], ...own })
export const otherMonitor = (over = {}, own = {}) =>
  agent({ id: 'a-seed', title: 'Seed the staging database', repo: 'infra', branch: 'worktree-seed-staging', state: 'working', cmd: 'Bash(tail -n 40 seed.log)', prompt: 'Seed staging with last week’s orders', stateSince: min(2), since: min(31), ctx: 66_000, monitor: true, last: { who: 'agent', text: 'The seed is half way through the orders.' }, monitors: [monitorRow({ key: 'a-seed:b2', kind: 'seed_progress.sh', description: 'Seed progress', startedAt: min(29), event: { line: '41200 of 80000 orders', tag: '', at: min(1) }, ...over })], ...own })

export const doneMore = () => [
  agent({ id: 'a-flags', title: 'Remove old feature flags', repo: 'web', branch: 'ENG-377-old-flags', role: 'worker', state: 'done', cmd: 'Nine flags are gone and the tests pass.', prompt: '/dominus:ticket-work https://acme.atlassian.net/browse/ENG-377', stateSince: hour(2), since: hour(2), ctx: 184_000, toReview: 1, tickets: ['ENG-377'], prs: [ghPr('web', 512, 'Remove nine old feature flags')], last: { who: 'agent', text: 'Nine flags are gone and the tests pass.' } }),
  agent({ id: 'a-test', title: 'Test ENG-398', repo: 'billing', branch: 'ENG-398-invoice-rounding', role: 'tester', state: 'done', cmd: 'All six cases pass, with screenshots.', prompt: '/dominus:test https://gitlab.acme.dev/platform/billing/-/merge_requests/128', stateSince: hour(4), since: hour(4), ctx: 91_000, tickets: ['ENG-398'], prs: [glPr('billing', 128, 'Round invoices once, at the end')], last: { who: 'agent', text: 'All six cases pass, with screenshots.' } }),
  agent({ id: 'a-cache', title: 'Cache the price list', repo: 'billing', branch: 'worktree-price-cache', state: 'done', cmd: 'The price list is cached for ten minutes.', prompt: 'Cache the price list', stateSince: hour(7), since: hour(7), ctx: 47_000, toReview: 2, last: { who: 'agent', text: 'The price list is cached for ten minutes.' } }),
  agent({ id: 'a-readme', title: 'Setup steps in the README', repo: 'docs', branch: 'worktree-readme-setup', role: 'todo', state: 'done', cmd: 'The setup steps match the installer now.', prompt: 'Fix the setup steps in the README', stateSince: day(1), since: day(1), ctx: 18_000, last: { who: 'agent', text: 'The setup steps match the installer now.' } }),
]
export const idleMore = () => [
  stopped({ id: 'a-migrate', title: 'Orders table migration', repo: 'api', branch: 'ENG-401-orders-migration', role: 'worker', prompt: 'Move the orders table to the new schema', stateSince: hour(20), since: hour(20), tickets: ['ENG-401'] }),
]
export const workingMore = () => [
  agent({ id: 'a-todo', title: 'Dark mode for the status page', repo: 'web', branch: 'worktree-status-dark-mode', role: 'todo', state: 'working', cmd: 'Thinking…', prompt: 'Add dark mode to the status page', stateSince: min(4), since: min(12), ctx: 22_000, last: { who: 'you', text: 'Add dark mode to the status page' } }),
]
export const busy = () => [...agents().filter(a => a.id !== 'a-mon-231'), ...workingMore(), ...doneMore(), ...idleMore(), prMonitor({ event: { line: '[push] head moved to 4be91c2', tag: 'push', at: min(6) } }), logMonitor(), otherMonitor()]

export const WEBHOOK_REPO = { id: '5d0c1f7a92be', folder: `${HOME}/docs`, brings: [{ what: '2 hooks', file: '.claude/settings.json' }, { what: '1 MCP server', file: '.mcp.json' }], starts: [{ title: 'Write the webhook docs', isAuto: false, at: min(2) }] }
export const trustRepo = (over = {}) => ({ ...WEBHOOK_REPO, ...over })

import { ok, min, hour, day, agent, ghPr, glPr, counts } from '../world.mjs'
const B = '\x1b[1m', D = '\x1b[2m', C = '\x1b[36m', G = '\x1b[32m', R = '\x1b[31m', Y = '\x1b[33m', M = '\x1b[35m', X = '\x1b[0m'
const top = (model, dir) => `${M}✻${X} ${B}Claude Code${X}\n  ${D}${model} · ${dir}${X}\n\n`
const box = hint => `\n${D}${'─'.repeat(78)}${X}\n${B}>${X} \n${D}${'─'.repeat(78)}${X}\n${D}  ${hint}${X}\x1b[2A\r\x1b[2C`
export const talk = {
  'a-checkout': top('Opus 5.5', '~/projects/api/.claude/worktrees/ENG-412-retry-checkouts') + `${D}>${X} /dominus:ticket-work ENG-412\n\n${G}●${X} The retry is in place. I need to run the checkout tests before I commit.\n\n${C}●${X} ${B}Update${X}(src/checkout/charge.ts)\n  ⎿  Added 18 lines, removed 4 lines\n\n${C}●${X} ${B}Bash${X}(npm test -- checkout)\n  ⎿  ${D}Waiting for permission…${X}\n\n${B}Bash command${X}\n\n  npm test -- checkout\n  ${D}Run the checkout tests${X}\n\nDo you want to proceed?\n${C}❯ 1. Yes${X}\n  2. Yes, and don't ask again for npm test in this folder\n  3. No, and tell Claude what to do differently\n\x1b[?25l`,
  'a-crashed': top('Opus 5.5', '~/projects/api/.claude/worktrees/import-old-orders') + `${D}>${X} Import the old orders\n\n${C}●${X} ${B}Read${X}(db/import.ts)\n  ⎿  Read 188 lines\n\n${C}●${X} ${B}Bash${X}(npm run import -- --dry-run)\n  ⎿  Interrupted\n` + box('⏵⏵ auto mode on'),
  'a-parser': top('Opus 5.5', '~/projects/web/.claude/worktrees/streaming-tokenizer') + `${D}>${X} Refactor the parser into a streaming tokenizer\n\n${G}●${X} I'll start with the tokenizer and leave the parser's output as it is.\n\n${C}●${X} ${B}Read${X}(src/parse/tokenizer.ts)\n  ⎿  Read 214 lines\n\n${G}●${X} Moving the string states into their own table.\n\n${Y}✻ Reading… (1m 04s · esc to interrupt)${X}\n` + box('⏵⏵ auto mode on'),
  'a-login': top('Opus 5.5', '~/projects/api/.claude/worktrees/login-cookie-path') + `${D}>${X} Fix the login bug on /admin\n\n${C}●${X} ${B}Update${X}(src/auth/session.ts)\n  ⎿  Added 3 lines, removed 1 line\n\n${C}●${X} ${B}Bash${X}(npm test -- auth)\n  ⎿  ${G}24 passed${X}, 0 failed\n\n${G}●${X} Fixed: the session cookie had the wrong path. Four files changed and the\n  tests pass.\n` + box('⏵⏵ auto mode on'),
  'a-mon-231': top('Sonnet 5.5', '~/projects/api') + `${D}>${X} /dominus:pr-babysit https://github.com/acme/api/pull/231\n\n${C}●${X} ${B}Monitor${X}(PR #231 pipeline, rebase state, comments)\n  ⎿  Monitor started · task b1\n\n${G}●${X} The pipeline is running. Nothing needs you.\n` + box('⏵⏵ auto mode on'),
}
const said = (dir, prompt, calls, reply) => top('Opus 5.5', dir) + `${D}>${X} ${prompt}\n\n` + calls.map(([name, arg, out]) => `${C}●${X} ${B}${name}${X}(${arg})\n  ⎿  ${out}\n\n`).join('') + `${G}●${X} ${reply}\n` + box('⏵⏵ auto mode on')
talk['a-rev-231'] = said('~/projects/api/.claude/worktrees/ENG-412-retry-checkouts', '/dominus:review https://github.com/acme/api/pull/231', [['Read', 'src/checkout/charge.ts', 'Read 96 lines'], ['Bash', 'git diff origin/main', '3 files changed, 41 insertions(+), 6 deletions(-)']], 'The retry is right. I am checking what happens when the card is declined.')
talk['a-docs'] = said('~/projects/docs/.claude/worktrees/webhook-docs', 'Write the webhook docs', [['Write', 'guides/webhooks.md', 'Wrote 148 lines']], 'The webhook page is written, with one example for each event.')
talk['a-tab'] = said('~/projects/api', 'Tidy the seed data', [['Update', 'db/seed.ts', 'Added 22 lines, removed 61 lines']], 'The seed data has one account per plan.')
talk['a-nightly'] = said('~/projects/web/.claude/worktrees/nightly-checks', 'Run the nightly checks', [['Bash', 'npm run check:all', 'lint passed, types passed, 412 tests passed']], 'Every check passed.')
export const attachFailed = 'No job found with id job-a-parser\n\nclaude attach job-a-parser failed (exit 1).\nPress any key to close.'
export const shellText = `${G}dev@acme${X}:${C}~/projects/web/.claude/worktrees/streaming-tokenizer${X}$ git status -sb\n## worktree-streaming-tokenizer\n ${R}M${X} src/parse/tokenizer.ts\n${R}??${X} src/parse/states.ts\n${G}dev@acme${X}:${C}~/projects/web/.claude/worktrees/streaming-tokenizer${X}$ npm test -- parse\n\n${G}✔${X} reads a string with escapes ${D}(3.1ms)${X}\n${G}✔${X} reads a number with an exponent ${D}(0.8ms)${X}\n${G}✔${X} keeps the line of each token ${D}(1.2ms)${X}\n${D}ℹ tests 41\nℹ pass 41\nℹ fail 0${X}\n${G}dev@acme${X}:${C}~/projects/web/.claude/worktrees/streaming-tokenizer${X}$ `
const idOf = path => decodeURIComponent(path.split('/')[3])
export function terminals(w) {
  w.replies['GET /v1/agents/*/terminal'] = ({ path }) => ok({ argv: ['dominus-attach', idOf(path)], cwd: '/home/dev/projects' })
  w.replies['GET /v1/agents/*/shell'] = ({ path }) => ok({ argv: ['dominus-term', idOf(path)], cwd: '/home/dev/projects' })
  w.replies['POST /v1/agents/*/seen'] = { status: 204, type: '', body: null }
  w.pty = ({ argv }) => (argv[0] === 'dominus-term' ? shellText : (talk[argv[1]] ?? talk['a-parser']))
}
export const recount = w => { w.snapshot.counts = counts(w.snapshot.agents, { proposals: w.snapshot.proposals.length }) }
export const add = (w, ...list) => { w.snapshot.agents.push(...list); recount(w) }
export const edit = (w, id, o) => { Object.assign(w.snapshot.agents.find(a => a.id === id), o); recount(w) }
export const drop = (w, id) => { const at = w.snapshot.agents.findIndex(a => a.id === id); w.snapshot.agents.splice(at, 1); recount(w) }
export const stopped = o => agent({ state: 'idle', isStopped: true, lane: 'idle', where: 'stopped', cmd: 'stopped, with no process', ctx: 0, model: '', ...o })
export const member = (id, title, role, part, isLive = true) => ({ id, title, role, part, isLive })
export const family = (pr, o) => ({ key: pr.url.toLowerCase(), url: pr.url, forge: pr.forge, repo: pr.repo, ref: pr.ref, title: pr.title, state: 'open', ticket: '', agents: [], ...o })
export const tickets = w => {
  const t = (key, title) => ({ key, title, url: `https://acme.atlassian.net/browse/${key}` })
  const was = w.replies['GET /v1/tickets']
  w.replies['GET /v1/tickets'] = { ...was, body: { ...was.body, tickets: [t('ENG-412', 'Retry failed checkouts'), t('ENG-398', 'Round invoices once'), t('ENG-431', 'Retry webhooks that time out'), t('ENG-377', 'Show the tax on refunds')] } }
}
export const past = (id, title, o = {}) => {
  const repo = o.repo ?? 'api', worktree = o.worktree ?? ''
  return { id, jobId: `job-${id}`, title, repo, worktree, branch: worktree ? `worktree-${worktree}` : '', ticket: '', cwd: `/home/dev/projects/${repo}${worktree ? `/.claude/worktrees/${worktree}` : ''}`, prompt: '', startedAt: hour(6), endedAt: hour(4), how: 'finished', kind: 'agent', role: 'new', hasFolder: true, ...o }
}
export const pasts = () => [
  past('p-refunds', 'Show the tax on refunds', { repo: 'billing', worktree: 'ENG-377-refund-tax', branch: 'ENG-377-refund-tax', ticket: 'ENG-377', role: 'worker', startedAt: hour(7), endedAt: hour(4) + 12 * 60_000, prompt: '/dominus:ticket-work https://acme.atlassian.net/browse/ENG-377' }),
  past('p-flaky', 'Flaky upload test', { repo: 'web', worktree: 'flaky-upload-test', how: 'failed', startedAt: hour(9), endedAt: hour(8) + 22 * 60_000 }),
  past('p-seats', 'Count seats per team', { repo: 'billing', how: 'closed', startedAt: day(1) - 2 * 3_600_000, endedAt: day(1) }),
  past('p-rev-377', 'Review ENG-377', { repo: 'billing', worktree: 'ENG-377-refund-tax', branch: 'ENG-377-refund-tax', ticket: 'ENG-377', role: 'reviewer', startedAt: day(1) - 3_600_000, endedAt: day(1) - 1_800_000 }),
  past('p-alerts', 'Quiet the disk alerts', { repo: 'infra', how: 'closed', startedAt: day(2) - 3_600_000, endedAt: day(2) }),
  past('p-search', 'Search by customer email', { repo: 'web', worktree: 'search-by-email', startedAt: day(2) - 9 * 3_600_000, endedAt: day(2) - 7 * 3_600_000 }),
  past('p-openapi', 'Split the OpenAPI file', { repo: 'docs', startedAt: day(3) - 3_600_000, endedAt: day(3) }),
  past('p-cors', 'CORS for the sandbox', { repo: 'api', worktree: 'cors-for-sandbox', how: 'closed', startedAt: day(4) - 3_600_000, endedAt: day(4) }),
]
export const run = (key, o) => ({ key, agentId: key.split(':')[0], kind: 'pr', group: 'watching', state: 'watching', title: '', target: '', forge: 'gh', startedAt: hour(1), lastEvent: null, ended: null, waits: [], handed: [], standIn: null, ...o })
export const runs = () => [run('a-mon-231:b1', { title: 'monitor #231', target: 'api #231', url: ghPr('api', 231).url, startedAt: min(44), lastEvent: { line: '[pipeline] unit is running, 7 of 12 done', tag: 'pipeline', at: min(6) } })]
export { ghPr, glPr }
export const snap = t => t.page.getByTestId('toast').evaluate(e => { e.style.width = `${Math.ceil(e.getBoundingClientRect().width)}px`; e.style.boxSizing = 'border-box'; e.style.willChange = 'transform' })

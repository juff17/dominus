import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { Rule } from '../../settings/automations.ts'
import { aRule, rulesWith } from '../../settings/rule-fixtures.test.ts'
import { SAFE_GIT } from '../../core/git.ts'
import { GITLAB_HOST, LOGIN, mrUrl, TEAM_PROJECT } from '../../../tests/fixtures/names.ts'

process.env.AGENT_HUB_SETTINGS = '/nonexistent/agent-hub/settings.json'
process.env.AGENT_HUB_LOG_DIR ??= mkdtempSync(join(tmpdir(), 'review-agents-'))

const { RETRY_MS, headRef, prWorktree, reviewAgents, reviewSpec, reviewsDue } = await import('./review-agents.ts')
const { launch } = await import('../../agents/launch.ts')
const { load, set } = await import('../../settings/settings.ts')
type Pr = import('../../clients/forge/prs.ts').Pr
type HostResult = import('../../clients/forge/prs.ts').HostResult
type Settings = import('../../settings/catalog.ts').Settings
type TicketSpec = import('../../agents/launch.ts').TicketSpec

const NOW = Date.UTC(2026, 11, 8, 12)
const PR: Pr = {
  forge: 'gh',
  host: 'github.com',
  repo: 'amy/site',
  number: 12,
  url: 'https://github.com/amy/site/pull/12',
  title: 'New header',
  draft: false,
  author: 'amy',
  head: 'amy/header',
  base: 'main',
  createdAt: NOW,
  pipeline: { state: 'passed', job: '', done: 1, total: 1 },
  reviews: { approvedBy: [], required: 1, changes: false, waiting: true, threads: 0, reviewers: [LOGIN] },
  branch: { state: 'ok', behind: 0 },
  mine: false,
  review: true,
  asked: true,
}
const GL_PR: Pr = { ...PR, forge: 'gl', host: GITLAB_HOST, repo: TEAM_PROJECT, number: 5, url: mrUrl(5, TEAM_PROJECT, GITLAB_HOST) }
const host = (prs: Pr[], more: Partial<HostResult> = {}): HostResult => ({ forge: 'gh', host: 'github.com', me: LOGIN, at: NOW, ms: 1, prs, ok: true, ...more }) as HostResult
const quiet = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} }

function box({ on = true, asked = {} as Parameters<typeof aRule>[4], failStart = '', extra = [] as readonly Rule[], world = {} as Partial<Parameters<typeof reviewAgents>[0]> } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'review-agents-'))
  const clone = join(dir, 'site')
  mkdirSync(clone)
  const gitCalls: string[][] = []
  const starts: TicketSpec[] = []
  let now = NOW
  const settings = { ...load(), automations: rulesWith({ 'github-asked-me-review': { isOn: on, ...asked } }, extra) } as Settings
  const agents = reviewAgents({
    run: async args => {
      gitCalls.push(args.slice(1))
      const out = args.includes('remote') ? 'upstream\tgit@github.com:amy/site.git (fetch)\norigin\tgit@github.com:jd/site.git (fetch)\n' : args.includes('rev-parse') ? 'abc123def4567890\n' : ''
      return { ok: true, out, err: '', exit: 0 }
    },
    start: async spec => (starts.push(spec), { err: failStart, jobId: failStart ? '' : 'job1' }),
    settings: () => settings,
    file: join(dir, 'review-agents.json'),
    now: () => now,
    log: quiet,
    ...world,
  })
  const checkouts = new Map([['github.com/amy/site', clone]])
  return { dir, clone, agents, gitCalls, starts, checkouts, settings, later: (ms: number) => (now += ms), done: () => rmSync(dir, { recursive: true, force: true }) }
}

test('due: asked PRs on hosts read this time, none started or busy; not a PR you only reviewed, nor your own', () => {
  const reviewed = { ...PR, url: 'u/reviewed', asked: false }
  const mine = { ...PR, url: 'u/mine', mine: true }
  const down = host([{ ...PR, url: 'u/down' }], { ok: false, why: 'failed', err: 'x' } as Partial<HostResult>)
  const due = reviewsDue([host([PR, reviewed, mine, { ...PR, url: 'u/started' }, { ...PR, url: 'u/busy' }]), down], rulesWith({ 'github-asked-me-review': { isOn: true } }), NOW, { 'u/started': { at: 1, job: '' } }, url => url === 'u/busy')
  assert.deepEqual(
    due.map(d => [d.pr.url, d.scope]),
    [[PR.url, 'review']],
  )
})

test('due: the half and environment come from the rule that fired, and review only takes no environment', () => {
  const env = 'a1b2c3d4e5f6'
  const at = (scope: 'both' | 'review' | 'test') => reviewsDue([host([PR])], rulesWith({ 'github-asked-me-review': { isOn: true, scope, env } }), NOW, {}, () => false)[0]
  assert.deepEqual([at('both').scope, at('both').env], ['both', env])
  assert.deepEqual([at('test').scope, at('test').env], ['test', env])
  assert.deepEqual([at('review').scope, at('review').env], ['review', ''])
  const opened = reviewsDue([host([{ ...PR, asked: false }])], rulesWith({}, [aRule('github', 'opened', 'anyone', 'review')]), NOW, {}, () => false)[0]
  assert.equal(opened.scope, 'review', 'Review new PRs starts on review only')
})

test('the PR head to fetch and the worktree it reads in, inside the clone', () => {
  assert.equal(headRef(PR), 'refs/pull/12/head')
  assert.equal(headRef(GL_PR), 'refs/merge-requests/5/head')
  assert.equal(prWorktree('/c/site', PR), '/c/site/.claude/worktrees/review-pr-12-amy-header')
  assert.equal(prWorktree('/c/site', GL_PR), '/c/site/.claude/worktrees/review-mr-5-amy-header')
})

test('switched off, nothing starts', async () => {
  const b = box({ on: false })
  try {
    await b.agents.check([host([PR])], b.checkouts)
    assert.deepEqual([b.gitCalls, b.starts], [[], []])
    assert.equal(b.agents.states().size, 0)
  } finally {
    b.done()
  }
})

test('asked to review: fetches the head from the PR’s own remote, makes a detached worktree, starts one read-only review in feedback mode', async () => {
  const b = box()
  try {
    await b.agents.check([host([PR])], b.checkouts)
    const wt = prWorktree(b.clone, PR)
    assert.deepEqual(b.gitCalls, [
      [...SAFE_GIT, '-C', b.clone, 'remote', '-v'],
      [...SAFE_GIT, '-C', b.clone, 'fetch', '--quiet', '--upload-pack=git-upload-pack', '--end-of-options', 'upstream', 'refs/pull/12/head'],
      [...SAFE_GIT, '-C', b.clone, 'rev-parse', '--verify', 'FETCH_HEAD^{commit}'],
      [...SAFE_GIT, '-C', b.clone, 'worktree', 'add', '--quiet', '--detach', wt, 'abc123def4567890'],
    ])
    assert.equal(b.starts.length, 1)
    const [spec] = b.starts
    assert.deepEqual([spec.kind, spec.role, spec.fix, spec.url, spec.cwd], ['ticket', 'review', false, PR.url, wt])
    assert.equal(spec.readOnly, true)
    assert.deepEqual(spec.lines, ['Role: reviewer', `Repo: ${b.clone}`, `Worktree: ${wt} (detached at the PR's head, abc123def456)`])
    assert.equal(b.agents.states().get(PR.url)?.state, 'started')
    assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(b.dir, 'review-agents.json'), 'utf8'))), [PR.url])
  } finally {
    b.done()
  }
})

test('one per PR: no second agent on the next refresh, nor after a restart', async () => {
  const b = box()
  try {
    await b.agents.check([host([PR])], b.checkouts)
    await b.agents.check([host([PR])], b.checkouts)
    assert.equal(b.starts.length, 1)
    const again = reviewAgents({ run: async () => ({ ok: true, out: '', err: '', exit: 0 }), start: async spec => (b.starts.push(spec), { err: '', jobId: '' }), settings: () => b.settings, file: join(b.dir, 'review-agents.json'), now: () => NOW, log: quiet })
    await again.check([host([PR])], b.checkouts)
    assert.equal(b.starts.length, 1)
  } finally {
    b.done()
  }
})

test('a PR opened by someone a rule names gets a reviewer, whether or not you were asked', async () => {
  const b = box({ on: false, extra: [aRule('github', 'opened', `@${PR.author}`, 'review')] })
  try {
    const fresh = { ...PR, asked: false, createdAt: NOW - 1000 }
    const old = { ...fresh, url: `${PR.url}0`, number: 120, createdAt: NOW - 8 * 24 * 3600_000 }
    const other = { ...fresh, url: `${PR.url}1`, number: 121, author: 'zoe' }
    await b.agents.check([host([fresh, old, other])], b.checkouts)
    assert.deepEqual(b.starts.map(s => s.url), [PR.url])
  } finally {
    b.done()
  }
})

test('at most five reviewers start at a time, and the rest on the next reads', async () => {
  const b = box({ on: false, extra: [aRule('github', 'opened', 'anyone', 'review')] })
  try {
    const many = Array.from({ length: 7 }, (_, i) => ({ ...PR, asked: false, number: 200 + i, url: `https://github.com/amy/site/pull/${200 + i}`, createdAt: NOW - 1000 }))
    const noClone = Array.from({ length: 6 }, (_, i) => ({ ...PR, asked: false, repo: 'amy/elsewhere', number: 300 + i, url: `https://github.com/amy/elsewhere/pull/${300 + i}`, createdAt: NOW - 1000 }))
    await b.agents.check([host([...noClone, ...many])], b.checkouts)
    assert.equal(b.starts.length, 5)
    await b.agents.check([host([...noClone, ...many])], b.checkouts)
    assert.equal(new Set(b.starts.map(s => s.url)).size, 7)
  } finally {
    b.done()
  }
})

test('two refreshes at once start one agent', async () => {
  const b = box()
  try {
    await Promise.all([b.agents.check([host([PR])], b.checkouts), b.agents.check([host([PR])], b.checkouts)])
    assert.equal(b.starts.length, 1)
  } finally {
    b.done()
  }
})

test('no clone: no agent, and Monitors is told why; a clone found later gets one', async () => {
  const b = box()
  try {
    await b.agents.check([host([PR])], new Map())
    assert.deepEqual([b.gitCalls, b.starts], [[], []])
    assert.deepEqual(b.agents.states().get(PR.url), { state: 'no-clone', note: 'No reviewer: no clone of amy/site on this machine' })
    await b.agents.check([host([PR])], b.checkouts)
    assert.equal(b.starts.length, 1)
    assert.equal(b.agents.states().get(PR.url)?.state, 'started')
  } finally {
    b.done()
  }
})

test('a start that failed says why, and is tried again only after a while', async () => {
  const b = box({ failStart: 'claude not found' })
  try {
    await b.agents.check([host([PR])], b.checkouts)
    assert.deepEqual(b.agents.states().get(PR.url), { state: 'failed', note: 'Reviewer didn’t start: claude not found' })
    await b.agents.check([host([PR])], b.checkouts)
    assert.equal(b.starts.length, 1, 'not every refresh')
    b.later(RETRY_MS)
    await b.agents.check([host([PR])], b.checkouts)
    assert.equal(b.starts.length, 2)
  } finally {
    b.done()
  }
})

test('with the clock set back an hour, a start that failed is still tried again', async () => {
  const b = box({ failStart: 'claude not found' })
  try {
    await b.agents.check([host([PR])], b.checkouts)
    b.later(-3_600_000)
    await b.agents.check([host([PR])], b.checkouts)
    b.later(RETRY_MS)
    await b.agents.check([host([PR])], b.checkouts)
    assert.equal(b.starts.length, 2)
  } finally {
    b.done()
  }
})

test('a start that can’t be written down is still not started twice', { skip: process.getuid?.() === 0 }, async () => {
  const b = box()
  try {
    const file = join(b.dir, 'review-agents.json')
    writeFileSync(file, '{}')
    chmodSync(file, 0o000)
    await b.agents.check([host([PR])], b.checkouts)
    await b.agents.check([host([PR])], b.checkouts)
    assert.equal(b.starts.length, 1)
    assert.equal(b.agents.states().get(PR.url)?.state, 'started')
  } finally {
    b.done()
  }
})

test('the launch of a review only: <PR> --review-only --feedback for dominus:check, read-only, with the read-only rules in its settings', () => {
  const spec = reviewSpec(PR, '/c/site', '/c/site/.claude/worktrees/review-pr-12', 'abc123', load(), 'review')
  const plan = launch(spec)
  const prompt = plan.argv.at(-1)!
  assert.match(prompt, /^https:\/\/github\.com\/amy\/site\/pull\/12 --review-only --feedback\n/)
  const rules = plan.argv[plan.argv.indexOf('--append-system-prompt') + 1]
  assert.match(rules, /load the dominus:check skill [\s\S]*You are read-only/)
  assert.doesNotMatch(rules, /This session is for the ticket/, 'no rules for a writer or a ticket')
  assert.equal(plan.name, 'review amy/site #12')
  const settings = JSON.parse(plan.argv[plan.argv.indexOf('--settings') + 1]) as { permissions: { allow: string[]; deny: string[] } }
  for (const rule of ['Edit', 'Write', 'Bash(git commit*)', 'Bash(git push*)', 'Bash(gh pr merge*)']) assert.ok(settings.permissions.deny.includes(rule), rule)
})

test('a review request that tests starts the reviewer able to run the app, in its own worktree', async () => {
  const b = box({ asked: { scope: 'both' } })
  try {
    await b.agents.check([host([PR])], b.checkouts)
    await b.agents.check([host([PR])], b.checkouts)
    const wt = prWorktree(b.clone, PR)
    assert.equal(b.starts.length, 1, 'one reviewer per PR, whatever it does')
    const [spec] = b.starts
    assert.deepEqual([spec.role, spec.scope, spec.fix, spec.url, spec.cwd, spec.readOnly], ['review', 'both', false, PR.url, wt, undefined])
    assert.deepEqual(b.agents.states().get(PR.url), { state: 'started', note: 'Reviewer started; its comments wait in Approvals' })
  } finally {
    b.done()
  }
})

test('the launch of a reviewer that tests: <PR> --feedback for dominus:check, with the reviewer’s settings', () => {
  const v = load()
  const at = (scope: 'both' | 'test', more: Partial<Settings>) => reviewSpec(PR, '/c/site', '/c/site/.claude/worktrees/review-pr-12', 'abc123', { ...v, ...more } as Settings, scope)
  const spec = at('both', { 'tickets.review.effort': 'low' })
  const plan = launch(spec)
  assert.match(plan.argv.at(-1)!, /^https:\/\/github\.com\/amy\/site\/pull\/12 --feedback\n/)
  assert.deepEqual([plan.name, spec.readOnly, spec.effort], ['review amy/site #12', undefined, 'low'])
  assert.equal(launch(at('both', { 'general.coder': 'antigravity' })).coder, 'antigravity', 'in the coding agent in Settings')
  assert.match(launch(at('test', {})).argv.at(-1)!, / --test-only --feedback\n/)
})

test('only a reviewer that tests your own new PR is told to propose its proof', async () => {
  const mine = { ...PR, mine: true, asked: false, author: LOGIN, createdAt: NOW - 1000 }
  const theirs = { ...PR, asked: false, createdAt: NOW - 1000 }
  const linesFor = async (pr: Pr, which: string, scope: 'both' | 'review' | 'test', isOn = true) => {
    const b = box({ on: false, extra: [{ ...aRule('github', 'opened', which, 'review'), scope, isOn }] })
    try {
      await b.agents.check([host([pr])], b.checkouts)
      await b.agents.check([host([pr])], b.checkouts)
      return b.starts.map(spec => launch(spec).argv.at(-1)!.split('\n')[0])
    } finally {
      b.done()
    }
  }
  const start = PR.url
  assert.deepEqual(await linesFor(mine, 'me', 'both'), [`${start} --proof --feedback`])
  assert.deepEqual(await linesFor(mine, 'me', 'test'), [`${start} --test-only --proof --feedback`])
  assert.deepEqual(await linesFor(mine, 'me', 'review'), [`${start} --review-only --feedback`], 'nothing is tested, so there is no proof')
  assert.match(launch(reviewSpec({ ...GL_PR, mine: true }, '/c/api', '/c/api/wt', 'abc123', load(), 'both')).argv.at(-1)!, / --proof --feedback\n/, 'GitLab too')
  assert.deepEqual(await linesFor(mine, 'me', 'both', false), [], 'the rule is off')
  assert.deepEqual(await linesFor(theirs, 'anyone', 'both'), [`${start} --feedback`], 'someone else’s PR gets no proof')
})

test('a rule that tests with an environment hands the reviewer its values, and a gone one starts nothing', async () => {
  const QA = { id: 'a1b2c3d4e5f6', name: 'QA', instructions: '', values: [{ name: 'BASE_URL', value: 'https://qa.example', isSecret: false }] }
  const RUN = { DOMINUS_TEST_ENV: '/run/x', PLAYWRIGHT_MCP_SECRETS_FILE: '/run/x/secrets.env' }
  const runs: string[] = []
  const world = {
    environment: (id: string) => (id === QA.id ? QA : { gone: true as const }),
    testRun: () => ({ env: RUN, claim: (job: string) => void runs.push(`claim ${job}`), drop: () => void runs.push('drop') }),
  }
  const b = box({ asked: { scope: 'test', env: QA.id }, world })
  try {
    await b.agents.check([host([PR])], b.checkouts)
    const [spec] = b.starts
    assert.deepEqual([spec.role, spec.scope, spec.env], ['review', 'test', RUN])
    const { argv } = launch(spec)
    const { env } = JSON.parse(argv[argv.indexOf('--settings') + 1])
    assert.deepEqual([env.DOMINUS_TEST_ENV, env.PLAYWRIGHT_MCP_SECRETS_FILE], [RUN.DOMINUS_TEST_ENV, RUN.PLAYWRIGHT_MCP_SECRETS_FILE], 'The launched session must carry the environment, or Playwright types a secret’s name in place of its value.')
    assert.ok(spec.hub?.some(line => /QA environment/.test(line)))
    assert.deepEqual(runs, ['claim job1'])
  } finally {
    b.done()
  }
  const gone = box({ asked: { scope: 'test', env: 'ffffffffffff' }, world })
  try {
    await gone.agents.check([host([PR])], gone.checkouts)
    assert.equal(gone.starts.length, 0)
    assert.equal(gone.agents.states().get(PR.url)?.state, 'failed')
  } finally {
    gone.done()
  }
})

test('a read-only review Antigravity can’t run is refused before a worktree is made', async t => {
  const was = process.env.AGENT_HUB_SETTINGS
  t.after(() => {
    process.env.AGENT_HUB_SETTINGS = was
  })
  process.env.AGENT_HUB_SETTINGS = join(mkdtempSync(join(tmpdir(), 'review-settings-')), 'settings.json')
  set('general.coder', 'antigravity')
  const b = box()
  try {
    await b.agents.check([host([PR])], b.checkouts)
    assert.deepEqual([b.gitCalls, b.starts, b.agents.states().get(PR.url)?.state], [[], [], 'failed'])
  } finally {
    b.done()
  }
})

import assert from 'node:assert/strict'
import { type ChildProcess, execFileSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { NO_FSMONITOR } from '../../core/git.ts'
import type { Rule } from '../../settings/automations.ts'
import { aRule, rulesWith } from '../../settings/rule-fixtures.test.ts'

import { GENERAL } from '../../core/prompts/shared.ts'
import { BRANCH_LINE, FOLDER_LINE, ROLE_LINE, TICKET_CORE } from '../../core/prompts/ticket.ts'
import { run } from '../../core/proc.ts'
import type { Settings } from '../../settings/catalog.ts'
import { systemPrompt } from '../../settings/prompts.ts'
import { set } from '../../settings/settings.ts'
import { ticketsService } from './service.ts'
import type { JiraTracker, World } from './ticket-world.ts'
import { readCache, readLinks } from './files.ts'
import { configOf } from './jira.ts'
import { BOARD, ENV, SETTINGS, type Spawned, fakeWorld, prefsAt, setup } from './fixtures.test.ts'
import type { JiraConfig } from './jira.ts'
import { startModel as start, ticketsOfAgents } from './board.ts'
import type { Agent } from '../../agents/classify.ts'
import { ACCOUNT_EMAIL, SITE_URL, ticketUrl } from '../../../tests/fixtures/names.ts'

process.env.AGENT_HUB_PROMPTS = '/nonexistent/prompts'
process.env.AGENT_HUB_SETTINGS = join(mkdtempSync(join(tmpdir(), 'tickets-settings-')), 'settings.json')
const RULES = (role: keyof typeof ROLE_LINE): string => systemPrompt([FOLDER_LINE, TICKET_CORE, ROLE_LINE[role], GENERAL])
const systemOf = (argv: readonly string[] = []): string => argv[argv.indexOf('--append-system-prompt') + 1] ?? ''

const prefs = prefsAt('/work')

const column = (id: string, act: string, more: Parameters<typeof aRule>[4] = {}): Rule => aRule('jira', 'column', id, act, { board: '42', ...more })
function withRules(w: World, extra: readonly Rule[]): void {
  const was = w.settings
  w.settings = () => ({ ...was(), automations: rulesWith({}, extra) })
}

const sandboxedArgs = (args: readonly string[] = []): boolean => 'sandbox' in JSON.parse(args[args.indexOf('--settings') + 1])

test('a refresh fetches the board and caches it for the next opening', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'tickets-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { w } = fakeWorld(dir)
  const s = start(setup, prefs)
  const fx = ticketsService(s, w)
  await fx.refresh()
  assert.equal(s.board?.unassigned.length, 4)
  const cache = readCache(w.cacheFile)
  assert.equal(cache?.boardId, '42')
  assert.equal(cache?.board?.mine.length, 2)
  assert.ok(!readFileSync(w.cacheFile, 'utf8').includes('secret-token'))
})

const io = (w: World): World => w

test('a first opening fetches the board at once, the fetch standing in for the check', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'tickets-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { w } = fakeWorld(dir)
  const s = start({ ...setup, check: { state: 'idle' } }, prefs)
  const fx = ticketsService(s, io(w))
  await fx.refresh()
  assert.equal(s.board?.unassigned.length, 4)
  assert.deepEqual(s.setup.check, { state: 'ok', name: 'Me' })
})

test('a first fetch that fails shows on the setup screen as the check failing', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'tickets-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { w } = fakeWorld(dir)
  const tr = w.tracker(configOf(ENV, SETTINGS))
  tr.board = async () => ({ ok: false, why: 'failed', err: 'HTTP 500' })
  const s = start({ ...setup, check: { state: 'idle' } }, prefs)
  const fx = ticketsService(s, io(w))
  await fx.refresh()
  assert.equal(s.board, null)
  assert.deepEqual(s.setup.check, { state: 'failed', why: 'failed', err: 'HTTP 500' })
})

test('picking a board fetches it straight away', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'tickets-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { w } = fakeWorld(dir)
  let board = ''
  const saved: Record<string, string> = {}
  const settings = () => ({ ...SETTINGS, 'jira.board': board, 'jira.boardName': saved['jira.boardName'] ?? '' }) as Settings
  const s = start({ ...setup, board: '', boardName: '' }, prefs)
  const fx = ticketsService(s, { ...io(w), settings, setSetting: (k, v) => void ((saved[k] = v), k === 'jira.board' && (board = v)) })
  await fx.pick({ id: '42', name: 'Payments', project: 'ENG' })
  await new Promise(r => setImmediate(r))
  assert.equal(s.board?.unassigned.length, 4)
  assert.equal(saved['jira.boardName'], 'Payments', 'its name is kept beside its id, for Settings to show')
  assert.equal(s.setup.boardName, 'Payments')
})

const limited = { state: 'failed' as const, why: 'limited' as const, err: 'HTTP 429', retryAfter: 60, at: 1_000_000 }

test('a board picked while Jira says to wait is saved and said, the read waiting', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'tickets-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { w } = fakeWorld(dir)
  let board = '7'
  const settings = () => ({ ...SETTINGS, 'jira.board': board }) as Settings
  const s = start({ ...setup, board: '7' }, prefs)
  s.board = structuredClone(BOARD)
  s.fetch = limited
  let reads = 0
  w.tracker(configOf(ENV, SETTINGS)).board = async () => (reads++, { ok: true, value: structuredClone(BOARD) })
  const fx = ticketsService(s, { ...io(w), settings, setSetting: (k, v) => void (k === 'jira.board' && (board = v)) })
  const r = await fx.pick({ id: '42', name: 'Payments', project: 'ENG' })
  assert.equal(board, '42')
  assert.equal(s.setup.board, '42')
  assert.deepEqual([r.isOk, r.message, reads], [true, 'Board set to Payments', 0])
})

test('a reconcile asked for while Jira says to wait runs once the wait is over', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'tickets-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { w } = fakeWorld(dir)
  const asked: string[][] = []
  const tr = w.tracker(configOf(ENV, SETTINGS))
  tr.board = async q => (asked.push(q?.reconcile ?? []), { ok: true, value: structuredClone(BOARD) })
  let now = 1_000_000
  const later: [() => void, number][] = []
  const s = start(setup, prefs)
  s.board = structuredClone(BOARD)
  s.fetch = limited
  const fx = ticketsService(s, { ...io(w), now: () => now, later: (fn, ms) => void later.push([fn, ms]) })
  await fx.refresh({ reconcile: ['ENG-1'] })
  await fx.refresh({ reconcile: ['ENG-2'] })
  assert.deepEqual(asked, [])
  assert.deepEqual(later.map(([, ms]) => ms), [60_000], 'one wake-up for both')
  now += 60_000
  later[0][0]()
  await new Promise(r => setImmediate(r))
  assert.deepEqual(asked, [['ENG-1', 'ENG-2']])
})

test('a passed check on the setup screen goes on to fetch the board', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'tickets-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { w } = fakeWorld(dir)
  const s = start({ ...setup, check: { state: 'failed', why: 'auth', err: 'HTTP 401' } }, prefs)
  const fx = ticketsService(s, io(w))
  await fx.check()
  assert.equal(s.board?.unassigned.length, 4)
})

test('starting an agent runs the skill on the ticket with its facts, never the token, and links the ticket', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'tickets-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { w, spawned, timers } = fakeWorld(dir)
  const s = start(setup, prefs)
  const fx = ticketsService(s, w)
  await fx.refresh()
  await fx.start(BOARD.unassigned[0], 'work', true)
  const bg = spawned.find(x => x.cmd === 'claude')
  assert.ok(bg)
  assert.ok(!sandboxedArgs(bg.args), 'the sandbox is off by default')
  const argv = bg.args.join(' ')
  assert.ok(!argv.includes('secret-token'))
  assert.deepEqual(bg.args.slice(0, 3), ['--bg', '--name', 'ENG-1: ENG-1 title'])
  assert.ok(bg.args.includes('opus') && bg.args.includes('medium') && bg.args.includes('auto'))
  const prompt = bg.args.at(-1) ?? ''
  assert.deepEqual(prompt.split('\n'), [
    '/dominus:work https://acme.atlassian.net/browse/ENG-1',
    'Ticket: ENG-1 (jira)',
    'Link: https://acme.atlassian.net/browse/ENG-1',
    'Site: https://acme.atlassian.net',
    'Status: In Progress',
    'Board: Payments, Sprint 42',
    'Role: worker',
    'Folder: /work',
  ])
  assert.equal(systemOf(bg.args), RULES('work'))
  const env = JSON.parse(bg.args[bg.args.indexOf('--settings') + 1]).env
  assert.equal(env.DOMINUS_TICKET_ROLE, 'work')
  assert.equal(env.DOMINUS_TICKET, 'ENG-1')
  assert.deepEqual(readLinks(w.linksFile), { 'ENG-1': { work: { name: 'ENG-1: ENG-1 title', at: 1_000_000 } } })
  assert.deepEqual(timers, [30_000, 120_000])
})

test('a reviewer runs its own skill and Settings, read-only facts, and the half it was given', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'tickets-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { w, spawned, timers } = fakeWorld(dir)
  const s = start(setup, prefs)
  const fx = ticketsService(s, w)
  await fx.refresh()
  await fx.start(BOARD.unassigned[0], 'review', false)
  const review = spawned.at(-1)
  assert.ok(review)
  assert.deepEqual(review.args.slice(0, 3), ['--bg', '--name', 'ENG-1: ENG-1 title'])
  assert.ok(review.args.includes('sonnet') && review.args.includes('high'))
  assert.deepEqual((review.args.at(-1) ?? '').split('\n'), [
    '/dominus:check https://acme.atlassian.net/browse/ENG-1 --feedback',
    'Ticket: ENG-1 (jira)',
    'Link: https://acme.atlassian.net/browse/ENG-1',
    'Site: https://acme.atlassian.net',
    'Status: To Do',
    'Board: Payments, Sprint 42',
    'Role: reviewer',
    'Folder: /work',
  ])
  assert.equal(systemOf(review.args), RULES('review'))
  assert.equal(JSON.parse(review.args[review.args.indexOf('--settings') + 1]).env.DOMINUS_TICKET_ROLE, 'review')
  await fx.start(BOARD.unassigned[0], 'review', true, '', '', 'test')
  const tester = spawned.at(-1)
  assert.ok(!tester?.args.includes('--chrome'), 'a reviewer starts without Chrome: agents test in a browser through Playwright')
  assert.match(tester?.args.at(-1) ?? '', /^\/dominus:check https:\/\/acme\.atlassian\.net\/browse\/ENG-1 --test-only --fix\n/)
  await fx.start(BOARD.unassigned[0], 'review', false, '', '', 'review')
  assert.match(spawned.at(-1)?.args.at(-1) ?? '', /^\/dominus:check https:\/\/acme\.atlassian\.net\/browse\/ENG-1 --review-only --feedback\n/)
  w.settings = () => ({ ...SETTINGS, 'tickets.review.scope': 'review' }) as Settings
  await fx.start(BOARD.unassigned[0], 'review', false)
  assert.match(spawned.at(-1)?.args.at(-1) ?? '', / --review-only --feedback\n/, 'with no half given, the Settings choice')
  assert.deepEqual(Object.keys(readLinks(w.linksFile)['ENG-1'] ?? {}), ['review'])
  assert.deepEqual(timers, [])
})

test('a role set to another installed skill runs it with the same link, mode and facts', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'tickets-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { w, spawned } = fakeWorld(dir)
  w.settings = () => ({ ...SETTINGS, 'tickets.review.skill': 'acme:deep-review', 'agents.skill': 'my-work' }) as Settings
  w.skills = () => [
    { id: 'acme:deep-review', name: 'deep-review', plugin: 'acme' },
    { id: 'my-work', name: 'my-work', plugin: '' },
  ]
  const s = start(setup, prefs)
  const fx = ticketsService(s, w)
  await fx.refresh()
  await fx.start(BOARD.unassigned[0], 'review', true)
  const lines = (spawned.at(-1)?.args.at(-1) ?? '').split('\n')
  assert.equal(lines[0], '/acme:deep-review https://acme.atlassian.net/browse/ENG-1 --fix')
  assert.deepEqual(lines.slice(1, 3), ['Ticket: ENG-1 (jira)', 'Link: https://acme.atlassian.net/browse/ENG-1'])
  assert.equal(systemOf(spawned.at(-1)?.args), RULES('review'))
  await fx.start(BOARD.unassigned[0], 'work', false)
  assert.match(spawned.at(-1)?.args.at(-1) ?? '', /^\/my-work https:\/\/acme\.atlassian\.net\/browse\/ENG-1\nTicket: ENG-1/)
})

test('a role set to a skill that is gone starts nothing and names the skill', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'tickets-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { w, spawned } = fakeWorld(dir)
  w.settings = () => ({ ...SETTINGS, 'tickets.review.skill': 'acme:qa' }) as Settings
  const s = start(setup, prefs)
  const fx = ticketsService(s, w)
  await fx.refresh()
  const r = await fx.start(BOARD.unassigned[0], 'review', false)
  assert.equal(r.isOk, false)
  assert.equal(r.code, 'no-skill')
  assert.match(r.message, /acme:qa/)
  assert.equal(spawned.filter(x => x.cmd === 'claude').length, 0)
})

test('links kept before roles read as the worker’s', t => {
  const dir = mkdtempSync(join(tmpdir(), 'tickets-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'links.json')
  writeFileSync(file, JSON.stringify({ 'ENG-1': { name: 'old', at: 5 }, 'ENG-2': { review: { name: 'r', at: 6 }, bogus: { name: 'x', at: 1 } }, 'ENG-3': 7 }))
  assert.deepEqual(readLinks(file), { 'ENG-1': { work: { name: 'old', at: 5 } }, 'ENG-2': { review: { name: 'r', at: 6 } } })
})

test('with Find the repo first, the agent starts in the repo the finder is sure of, else in the folder', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'tickets-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const folder = join(dir, 'projects')
  for (const r of ['payouts', 'api']) mkdirSync(join(folder, r, '.git'), { recursive: true })
  const payouts = join(folder, 'payouts')
  const scouted: string[][] = []
  let sure = true
  const { w, spawned } = fakeWorld(dir)
  w.settings = () => ({ ...SETTINGS, 'tickets.folder': folder, 'tickets.findRepo': true, 'tickets.sandbox': true, 'locate.model': 'haiku', 'locate.effort': 'low', 'locate.timeoutSecs': 90, 'locate.depth': 3 }) as Settings
  w.run = async args => {
    scouted.push(args)
    return { ok: true, out: JSON.stringify({ structured_output: { repo: payouts, sure, candidates: [payouts] } }), err: '', exit: 0 }
  }
  const s = start(setup, prefs)
  const fx = ticketsService(s, w)
  await fx.refresh()
  await fx.start(BOARD.unassigned[0], 'work', true)
  assert.match(scouted[0].at(-1) ?? '', /The work:\nENG-1: ENG-1 title\nComponents: payouts\n\nRetry payouts that failed/)
  assert.equal(spawned.at(-1)?.cwd, payouts)
  assert.ok(sandboxedArgs(spawned.at(-1)?.args), 'Run in the sandbox is on')
  assert.ok((spawned.at(-1)?.args.at(-1) ?? '').split('\n').includes(`Repo: ${payouts}`))
  assert.ok(systemOf(spawned.at(-1)?.args).includes(BRANCH_LINE), 'no branch yet: any skill is told to make one the hub can find')
  await fx.start(BOARD.unassigned[0], 'review', true)
  assert.ok(!systemOf(spawned.at(-1)?.args).includes(BRANCH_LINE), 'a reviewer makes none')
  await fx.start(BOARD.unassigned[0], 'work', true)
  assert.match(systemOf(spawned.at(-1)?.args), /\n\nYour shell commands run in a sandbox\./)
  sure = false
  await fx.start(BOARD.unassigned[1], 'work', true)
  assert.equal(spawned.at(-1)?.cwd, folder)
  assert.ok((spawned.at(-1)?.args.at(-1) ?? '').split('\n').includes(`Folder: ${folder}`))
})

test("a sandboxed agent on a ticket in Dominus's checkout starts in the ticket's worktree", async t => {
  const dir = mkdtempSync(join(tmpdir(), 'tickets-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const checkout = realpathSync(join(import.meta.dirname, '..', '..', '..'))
  const made = join(checkout, '.claude', 'worktrees', 'ENG-1-eng-1-title')
  const { w, spawned } = fakeWorld(dir)
  w.settings = () => ({ ...SETTINGS, 'tickets.folder': checkout, 'tickets.sandbox': true }) as Settings
  const ran: string[][] = []
  w.run = async args => {
    ran.push(args)
    return { ok: true, out: args.includes('list') ? `worktree ${checkout}\nHEAD 0\nbranch refs/heads/main\n` : '', err: '', exit: 0 }
  }
  const s = start(setup, prefs)
  const fx = ticketsService(s, w)
  await fx.refresh()
  const r = await fx.start(BOARD.unassigned[0], 'work', true)
  assert.equal(r.tone, 'ok', r.message)
  assert.deepEqual(ran.at(-1), ['git', ...NO_FSMONITOR, '-C', checkout, 'worktree', 'add', '--no-track', '-b', 'ENG-1-eng-1-title', made, 'HEAD'])
  assert.equal(spawned.at(-1)?.cwd, made)
  const prompt = (spawned.at(-1)?.args.at(-1) ?? '').split('\n')
  assert.ok(prompt.some(l => l.startsWith('Worktree: ') && l.endsWith('ENG-1-eng-1-title (new branch ENG-1-eng-1-title)')))
  assert.match(systemOf(spawned.at(-1)?.args), /You start in your own worktree, made for this task/)
  const n = spawned.length
  const review = await fx.start(BOARD.unassigned[1], 'review', false)
  assert.equal(review.tone, 'bad')
  assert.match(review.message, /^ENG-2: a sandboxed reviewer can’t start in Dominus itself/)
  assert.equal(spawned.length, n)
})

test("a reviewer or tester starts in the ticket's worktree, sandboxed or not, and in the repo when it has no branch", async t => {
  const dir = mkdtempSync(join(tmpdir(), 'tickets-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const repo = join(dir, 'payouts')
  mkdirSync(join(repo, '.git'), { recursive: true })
  const real = realpathSync(repo)
  const tree = join(real, '.claude', 'worktrees', 'ENG-1-retry')
  mkdirSync(join(tree, '.git'), { recursive: true })
  const { w, spawned } = fakeWorld(dir)
  w.settings = () => ({ ...SETTINGS, 'tickets.folder': repo }) as Settings
  w.run = async args => ({ ok: true, out: args.includes('list') ? `worktree ${real}\nHEAD 0\nbranch refs/heads/main\n\nworktree ${tree}\nHEAD 1\nbranch refs/heads/ENG-1-retry\n` : '', err: '', exit: 0 })
  const s = start(setup, prefs)
  const fx = ticketsService(s, w)
  await fx.refresh()
  for (const scope of ['review', 'test'] as const) {
    const r = await fx.start(BOARD.unassigned[0], 'review', false, '', '', scope)
    assert.equal(r.tone, 'ok', r.message)
    assert.equal(spawned.at(-1)?.cwd, tree)
    assert.ok(!sandboxedArgs(spawned.at(-1)?.args), 'the sandbox is off')
    const prompt = (spawned.at(-1)?.args.at(-1) ?? '').split('\n')
    assert.ok(prompt.includes(`Worktree: ${tree} (existing branch ENG-1-retry)`))
    assert.match(systemOf(spawned.at(-1)?.args), /You start in the worktree of this ticket's existing branch/)
  }
  const r = await fx.start(BOARD.unassigned[1], 'review', false)
  assert.equal(r.tone, 'ok', r.message)
  assert.equal(spawned.at(-1)?.cwd, repo)
  assert.ok(!(spawned.at(-1)?.args.at(-1) ?? '').includes('Worktree: '))
  await fx.start(BOARD.unassigned[0], 'work', true)
  assert.equal(spawned.at(-1)?.cwd, tree)
})

test("an agent on a ticket with an earlier branch in its repo starts in that branch's worktree", async t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'tickets-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const repo = join(dir, 'payouts')
  mkdirSync(repo)
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { stdio: 'ignore' })
  git('init', '-q', '-b', 'main')
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'first')
  const { w, spawned } = fakeWorld(dir)
  w.settings = () => ({ ...SETTINGS, 'tickets.folder': repo, 'tickets.findRepo': true }) as Settings
  w.run = async args => {
    if (args[0] === 'git') return run(args)
    return { ok: true, out: JSON.stringify({ structured_output: { repo, sure: true, candidates: [repo] } }), err: '', exit: 0 }
  }
  const s = start(setup, prefs)
  const fx = ticketsService(s, w)
  await fx.refresh()
  await fx.start(BOARD.unassigned[0], 'work', true)
  assert.equal(spawned.at(-1)?.cwd, repo)
  assert.ok(!(spawned.at(-1)?.args.at(-1) ?? '').includes('Worktree: '))
  git('branch', 'eng-1-retry-payouts')
  const tree = join(repo, '.claude', 'worktrees', 'eng-1-retry-payouts')
  for (const role of ['work', 'review'] as const) {
    const r = await fx.start(BOARD.unassigned[0], role, true)
    assert.equal(r.tone, 'ok', r.message)
    assert.equal(spawned.at(-1)?.cwd, tree)
    const prompt = (spawned.at(-1)?.args.at(-1) ?? '').split('\n')
    assert.ok(prompt.includes(`Worktree: ${tree} (existing branch eng-1-retry-payouts)`), prompt.join('\n'))
    assert.match(systemOf(spawned.at(-1)?.args), /You start in the worktree of this ticket's existing branch, which the hub found/)
  }
})

test('the Atlassian MCP counts as set up under its own name or as the Atlassian plugin', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'tickets-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  for (const [found, ok] of [['atlassian', true], ['plugin:atlassian:atlassian', true], ['', false]] as const) {
    const { w } = fakeWorld(dir)
    const asked: string[] = []
    w.run = async args => {
      const name = args.at(-1) ?? ''
      asked.push(name)
      return name === found ? { ok: true, out: '', err: '', exit: 0 } : { ok: false, out: '', err: 'No MCP server', exit: 1 }
    }
    const s = start({ ...setup, mcp: null }, prefs)
    const fx = ticketsService(s, w)
    await fx.checkMcp(true)
    assert.equal(s.setup.mcp, ok, found || 'neither')
    assert.deepEqual(asked, found === 'atlassian' ? ['atlassian'] : ['atlassian', 'plugin:atlassian:atlassian'])
  }
})

test('Check again asks for the Atlassian MCP again, set up or not', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'tickets-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { w } = fakeWorld(dir)
  const s = start({ ...setup, mcp: null }, prefs)
  const fx = ticketsService(s, w)
  for (const again of [() => fx.check(), () => fx.refresh({ fresh: true })])
    for (const ok of [false, true]) {
      s.board = null
      w.run = async () => ({ ok, out: '', err: '', exit: ok ? 0 : 1 })
      // ast-grep-ignore: await-in-loop
      await again().then(() => new Promise(r => setImmediate(r)))
      assert.equal(s.setup.mcp, ok)
    }
})

test('the token kind and board come from .env and Settings', () => {
  const c = configOf({ ...ENV, JIRA_TOKEN_KIND: 'classic', JIRA_SITE: 'https://acme.atlassian.net/' }, SETTINGS)
  assert.deepEqual(c, { site: SITE_URL, email: ACCOUNT_EMAIL, token: 'secret-token', kind: 'classic', cloudId: '', boardId: '42', teamId: '', fieldDefaults: [] })
  assert.equal(configOf(ENV, SETTINGS).kind, 'scoped')
})

test('a new token of the same length makes a new Jira client', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'tickets-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { w } = fakeWorld(dir)
  let env = ENV
  const made: string[] = []
  const tracker = w.tracker
  const counted = (c: JiraConfig) => {
    made.push(c.token)
    return tracker(c)
  }
  const io = { ...w, env: () => env, tracker: counted }
  const fx = ticketsService(start(setup, prefs), io)
  await fx.refresh()
  await fx.refresh()
  env = { ...ENV, JIRA_API_TOKEN: 'fresh-token!' }
  await fx.refresh()
  assert.deepEqual(made, ['secret-token', 'fresh-token!'])
})

test('a ticket writer is made for the board asked for, once each', t => {
  const dir = mkdtempSync(join(tmpdir(), 'tickets-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const made: string[] = []
  const unread = () => assert.fail('nothing is read')
  const writer: World['writer'] = c => (made.push(c.boardId), { id: 'jira', fields: unread, file: unread })
  const fx = ticketsService(start(setup, prefs), { ...fakeWorld(dir).w, writer })
  const chosen = fx.writer()
  assert.notEqual(fx.writer('7'), chosen)
  assert.equal(fx.writer('42'), chosen)
  assert.deepEqual(made, ['42', '7'])
})

test('another JIRA_SITE asks its own cloud id, not the saved one, and who "me" is again', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'tickets-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { w } = fakeWorld(dir)
  let env: Record<string, string> = ENV
  const ids: string[] = []
  let asked = 0
  const inner = w.tracker(configOf(ENV, SETTINGS))
  const io: World = {
    ...w,
    env: () => env,
    settings: () => ({ ...SETTINGS, 'jira.cloudId': 'acme-cloud' }) as Settings,
    tracker: c => {
      ids.push(c.cloudId)
      return { ...inner, me: async () => (asked++, inner.me()) }
    },
  }
  const fx = ticketsService(start(setup, prefs), io)
  await fx.refresh()
  env = { ...ENV, JIRA_SITE: 'https://other.atlassian.net' }
  await fx.refresh()
  assert.deepEqual(ids, ['acme-cloud', ''], 'the saved id was asked of acme')
  assert.equal(asked, 2, 'me again for the other site')
})

test('pressing start again while an agent is starting starts no second one', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'tickets-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { w, spawned } = fakeWorld(dir)
  const fx = ticketsService(start(setup, prefs), w)
  await fx.refresh()
  const act = () => fx.start(BOARD.unassigned[0], 'work', true)
  const [first, second] = await Promise.all([act(), act()])
  assert.equal(first.isOk, true)
  assert.equal(second.code, 'starting')
  assert.equal(spawned.filter(x => x.cmd === 'claude').length, 1)
  await act()
  assert.equal(spawned.filter(x => x.cmd === 'claude').length, 2, 'once started, the key works again')
})

test('Tickets is busy while an agent starts, and settles once it is linked', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'tickets-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { w } = fakeWorld(dir)
  const fx = ticketsService(start(setup, prefs), w)
  await fx.refresh()
  assert.equal(fx.busy(), false)
  const started = fx.start(BOARD.unassigned[0], 'work', true)
  assert.equal(fx.busy(), true)
  await fx.settled()
  assert.equal(fx.busy(), false)
  assert.ok(readLinks(w.linksFile)['ENG-1']?.work)
  await started
})

test('a board picked while the old board’s read fails is read itself', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'tickets-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { w } = fakeWorld(dir)
  let board = '7'
  const settings = () => ({ ...SETTINGS, 'jira.board': board }) as Settings
  const tr = w.tracker(configOf(ENV, SETTINGS))
  let release: () => void = () => {}
  const reads: string[] = []
  tr.board = async () => {
    const id = board
    reads.push(id)
    if (reads.length === 1) {
      await new Promise<void>(r => void (release = r))
      return { ok: false, why: 'failed', err: 'HTTP 500' }
    }
    return { ok: true, value: { ...structuredClone(BOARD), id } }
  }
  const s = start({ ...setup, board: '7' }, prefs)
  const fx = ticketsService(s, { ...io(w), settings, setSetting: (k, v) => void (k === 'jira.board' && (board = v)) })
  const first = fx.refresh()
  await new Promise(r => setImmediate(r))
  const picked = fx.pick({ id: '42', name: 'Payments', project: 'ENG' })
  release()
  await first
  assert.equal((await picked).isOk, true)
  assert.deepEqual(reads, ['7', '42'])
  assert.equal(s.board?.id, '42')
})

test("a board picked while a read is on its way isn't cached under its id: the read is dropped and the new board read", async t => {
  const dir = mkdtempSync(join(tmpdir(), 'tickets-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { w } = fakeWorld(dir)
  let board = '7'
  const settings = () => ({ ...SETTINGS, 'jira.board': board }) as Settings
  const tr = w.tracker(configOf(ENV, SETTINGS))
  let release: () => void = () => {}
  const reads: string[] = []
  tr.board = async () => {
    const id = board
    reads.push(id)
    if (reads.length === 1) await new Promise<void>(r => void (release = r))
    return { ok: true, value: { ...structuredClone(BOARD), id } }
  }
  const s = start({ ...setup, board: '7' }, prefs)
  const fx = ticketsService(s, { ...io(w), settings, setSetting: (k, v) => void (k === 'jira.board' && (board = v)) })
  const first = fx.refresh()
  await new Promise(r => setImmediate(r))
  const picked = fx.pick({ id: '42', name: 'Payments', project: 'ENG' })
  release()
  await first
  assert.equal((await picked).message, 'Board set to Payments')
  assert.deepEqual(reads, ['7', '42'])
  assert.equal(s.board?.id, '42')
  assert.equal(readCache(w.cacheFile)?.board?.id, '42')
})

const bgAgent = (id: string, title: string, jobId: string | null): Agent => ({ id, kind: 'bg', title, jobId, state: 'idle', pane: null, monitors: [] }) as unknown as Agent

test('a started agent is linked by its job, and the session finds its ticket by it, renamed or off the board', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'tickets-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { w } = fakeWorld(dir)
  w.spawn = () => {
    const child = new EventEmitter() as ChildProcess
    const stdout = new EventEmitter()
    Object.assign(child, { stdout, stderr: new EventEmitter(), unref: () => {} })
    setImmediate(() => {
      stdout.emit('data', 'backgrounded · job-77\n')
      child.emit('close', 0)
    })
    return child
  }
  const s = start(setup, prefs)
  const fx = ticketsService(s, w)
  await fx.refresh()
  await fx.start(BOARD.unassigned[0], 'review', false)
  assert.deepEqual(readLinks(w.linksFile), { 'ENG-1': { review: { name: 'ENG-1: ENG-1 title', at: 1_000_000, jobId: 'job-77' } } })
  s.agents = [bgAgent('a1', 'renamed', 'job-77'), bgAgent('a2', 'ENG-1: ENG-1 title', 'job-other')]
  assert.deepEqual(ticketsOfAgents(s), { a1: { key: 'ENG-1', role: 'review' } })
  s.links['GONE-9'] = { work: { name: 'GONE-9-old', at: 1 } }
  s.agents.push(bgAgent('a3', 'GONE-9-old', 'job-3'))
  assert.deepEqual(ticketsOfAgents(s).a3, { key: 'GONE-9', role: 'work' })
  assert.equal(fx.url('GONE-9'), ticketUrl('GONE-9'))
})

test('a link past 30 days is dropped once its agent is gone, and kept while it is listed', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'tickets-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { w } = fakeWorld(dir)
  const day = 86_400_000
  const now = 100 * day
  w.now = () => now
  writeFileSync(w.linksFile, JSON.stringify({ 'OLD-1': { work: { name: 'old-listed', at: 1, jobId: 'job-1' } }, 'OLD-2': { work: { name: 'old-gone', at: 1 } } }))
  w.agents = () => [bgAgent('x', 'whatever', 'job-1')]
  const s = start(setup, prefs)
  const fx = ticketsService(s, w)
  fx.load()
  await fx.refresh()
  await fx.start(BOARD.unassigned[0], 'review', false)
  assert.deepEqual(Object.keys(readLinks(w.linksFile)).sort(), ['ENG-1', 'OLD-1'])
  writeFileSync(w.linksFile, JSON.stringify({ 'OLD-2': { work: { name: 'old-gone', at: 1 } } }))
  w.agents = () => null
  const s2 = start(setup, prefs)
  const fx2 = ticketsService(s2, w)
  fx2.load()
  await fx2.refresh()
  await fx2.start(BOARD.unassigned[0], 'review', false)
  assert.ok(readLinks(w.linksFile)['OLD-2'])
})


test('a dragged card shows in its new column at once, marked moving, and stays there once Jira moves it', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'tickets-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { w } = fakeWorld(dir)
  const tr = w.tracker(configOf(ENV, SETTINGS))
  const asked: { key: string; statusIds: readonly string[] }[] = []
  let answer: (v: Awaited<ReturnType<JiraTracker['move']>>) => void = () => {}
  tr.move = (key, statusIds) => {
    asked.push({ key, statusIds })
    return new Promise(r => (answer = r))
  }
  const reconciled: string[][] = []
  tr.board = async q => (reconciled.push(q?.reconcile ?? []), { ok: true, value: structuredClone(BOARD) })
  const s = start(setup, prefs)
  s.board = structuredClone(BOARD)
  const fx = ticketsService(s, w)
  const moving = fx.move('ENG-1', '1')
  assert.equal(s.board.unassigned.find(x => x.key === 'ENG-1')?.column, '1')
  assert.deepEqual(s.moving, { 'ENG-1': { from: '0', to: '1' } })
  assert.deepEqual(asked, [{ key: 'ENG-1', statusIds: ['3'] }])
  answer({ ok: true, value: { status: 'In Progress' } })
  const r = await moving
  assert.deepEqual([r.isOk, r.message], [true, 'Moved ENG-1 to In Progress'])
  assert.deepEqual(s.moving, {})
  assert.equal(s.board?.unassigned.find(x => x.key === 'ENG-1')?.column, '1')
  await new Promise(r => setImmediate(r))
  assert.deepEqual(reconciled, [['ENG-1']], 'the next read asks Jira to look at it again')
})

test('a move Jira refuses puts the card back and says why', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'tickets-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { w } = fakeWorld(dir)
  const tr = w.tracker(configOf(ENV, SETTINGS))
  const s = start(setup, prefs)
  s.board = structuredClone(BOARD)
  const fx = ticketsService(s, w)
  tr.move = async () => ({ ok: false, why: 'failed', err: 'no transition', refused: 'no-transition' })
  const none = await fx.move('ENG-4', '3')
  assert.equal(none.isOk, false)
  assert.match(none.message, /ENG-4 can’t go to Done: Jira’s workflow has no way there/)
  assert.equal(s.board.mine.find(x => x.key === 'ENG-4')?.column, '1')
  assert.deepEqual(s.moving, {})
  tr.move = async () => ({ ok: false, why: 'failed', err: 'the transition needs Resolution', refused: 'needs-fields', fields: ['Resolution'] })
  assert.match((await fx.move('ENG-4', '3')).message, /Jira asks for Resolution/)
  tr.move = async () => ({ ok: false, why: 'auth', err: 'HTTP 403 on /rest/api/3/issue/ENG-4/transitions', status: 403 })
  assert.match((await fx.move('ENG-4', '3')).message, /refused .*write:jira-work/)
  assert.equal(s.board.mine.find(x => x.key === 'ENG-4')?.column, '1')
})

test('a card dropped on its own column, or one still moving, asks nothing of Jira', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'tickets-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { w } = fakeWorld(dir)
  const tr = w.tracker(configOf(ENV, SETTINGS))
  let moves = 0
  let answer: (v: Awaited<ReturnType<JiraTracker['move']>>) => void = () => {}
  tr.move = () => {
    moves++
    return new Promise(r => (answer = r))
  }
  const s = start(setup, prefs)
  s.board = structuredClone(BOARD)
  const fx = ticketsService(s, w)
  assert.deepEqual([(await fx.move('ENG-1', '0')).isOk, moves], [true, 0])
  const first = fx.move('ENG-1', '2')
  const again = await fx.move('ENG-1', '3')
  assert.deepEqual([again.isOk, again.tone, moves], [false, 'warn', 1])
  assert.equal((await fx.move('ENG-99', '1')).code, 'not-found')
  assert.equal((await fx.move('ENG-2', '7')).code, 'not-found')
  answer({ ok: true, value: { status: 'In Review' } })
  await first
})

test('a board read while a card moves keeps it where it was dragged; a move in Jira by someone else shows after a read', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'tickets-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { w } = fakeWorld(dir)
  const tr = w.tracker(configOf(ENV, SETTINGS))
  let answer: (v: Awaited<ReturnType<JiraTracker['move']>>) => void = () => {}
  tr.move = () => new Promise(r => (answer = r))
  const elsewhere = structuredClone(BOARD)
  const eng2 = elsewhere.unassigned.find(x => x.key === 'ENG-2')
  if (eng2) eng2.column = '2'
  tr.board = async () => ({ ok: true, value: structuredClone(elsewhere) })
  const s = start(setup, prefs)
  s.board = structuredClone(BOARD)
  const fx = ticketsService(s, w)
  const moving = fx.move('ENG-1', '1')
  await fx.refresh()
  assert.equal(s.board?.unassigned.find(x => x.key === 'ENG-1')?.column, '1')
  assert.equal(s.board?.unassigned.find(x => x.key === 'ENG-2')?.column, '2')
  answer({ ok: false, why: 'failed', err: 'HTTP 500 on /rest/api/3/issue/ENG-1/transitions' })
  assert.match((await moving).message, /ENG-1 wasn’t moved: HTTP 500/)
  assert.equal(s.board?.unassigned.find(x => x.key === 'ENG-1')?.column, '0')
})

const claudes = (spawned: Spawned[]) => spawned.filter(x => x.cmd === 'claude')

test('with no rules a move starts no agent, and a move Jira reports on a read starts none either', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'tickets-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { w, spawned } = fakeWorld(dir)
  const s = start(setup, prefs)
  s.board = structuredClone(BOARD)
  const fx = ticketsService(s, w)
  assert.ok((await fx.move('ENG-1', '2')).isOk)
  await fx.settled()
  assert.equal(claudes(spawned).length, 0)
  withRules(w, [column('1', 'work')])
  const elsewhere = structuredClone(BOARD)
  const eng2 = elsewhere.unassigned.find(x => x.key === 'ENG-2')
  if (eng2) eng2.column = '1'
  w.tracker(configOf(ENV, SETTINGS)).board = async () => ({ ok: true, value: structuredClone(elsewhere) })
  await fx.refresh()
  await fx.settled()
  assert.equal(claudes(spawned).length, 0)
})

test('a move into a column with a reviewer rule starts it with the rule’s half, as a start by hand would', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'tickets-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { w, spawned } = fakeWorld(dir)
  withRules(w, [column('2', 'review', { opt: 'fix', scope: 'test' }), column('2', 'work', { board: '7' })])
  const s = start(setup, prefs)
  s.board = structuredClone(BOARD)
  const fx = ticketsService(s, w)
  assert.ok((await fx.move('ENG-1', '2')).isOk)
  await fx.settled()
  assert.deepEqual(Object.keys(s.links['ENG-1'] ?? {}), ['review'])
  const started = claudes(spawned)
  assert.equal(started.length, 1)
  assert.match(started[0].args.at(-1) ?? '', / --test-only --fix\n/)
  const byHand = fakeWorld(dir)
  const h = start(setup, prefs)
  h.board = structuredClone(BOARD)
  h.board.unassigned[0].column = '2'
  await ticketsService(h, byHand.w).start(BOARD.unassigned[0], 'review', true, '', '', 'test')
  const withoutSlot = ({ args, ...run }: (typeof started)[number]) => ({ ...run, args: args.map(a => a.replaceAll(/\b[0-9a-f]{16}\b/g, 'slot')) })
  assert.deepEqual(withoutSlot(started[0]), withoutSlot(claudes(byHand.spawned)[0]))
})

test('a rule that is off starts nothing', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'tickets-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { w, spawned } = fakeWorld(dir)
  withRules(w, [column('2', 'review', { isOn: false })])
  const s = start(setup, prefs)
  s.board = structuredClone(BOARD)
  const fx = ticketsService(s, w)
  assert.ok((await fx.move('ENG-1', '2')).isOk)
  await fx.settled()
  assert.equal(claudes(spawned).length, 0)
})

test('a ticket that already has the rule role starting or running gets no second one', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'tickets-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const running = [{ id: 'a1', kind: 'bg', title: 'old-review', state: 'working' } as Agent]
  for (const [what, agents, at, starts] of [
    ['running', running, 1, 0],
    ['starting', [], 1_000_000, 0],
    ['ended', [], 1, 1],
  ] as const) {
    const { w, spawned } = fakeWorld(dir)
    withRules(w, [column('2', 'review')])
    const s = start(setup, prefs)
    s.board = structuredClone(BOARD)
    const fx = ticketsService(s, { ...w, agents: () => [...agents], now: () => 1_000_000 })
    s.links['ENG-1'] = { review: { name: 'old-review', at } }
    assert.ok((await fx.move('ENG-1', '2')).isOk)
    await fx.settled()
    assert.equal(claudes(spawned).length, starts, what)
  }
})

test('a start a rule makes that fails is kept on the ticket with why, until that role starts', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'tickets-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { w } = fakeWorld(dir)
  withRules(w, [column('1', 'work')])
  let installed = false
  const s = start(setup, prefs)
  s.board = structuredClone(BOARD)
  const fx = ticketsService(s, { ...w, plugin: () => installed })
  assert.ok((await fx.move('ENG-1', '1')).isOk)
  await fx.settled()
  assert.equal(s.failed['ENG-1']?.role, 'work')
  assert.ok(s.failed['ENG-1']?.message)
  installed = true
  await fx.start(BOARD.unassigned[0], 'work', false)
  assert.equal(s.failed['ENG-1'], undefined)
})

test('a sandboxed start Antigravity can’t make is refused before the ticket is claimed', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'tickets-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
    set('general.coder', 'claude')
  })
  set('general.coder', 'antigravity')
  const { w, spawned } = fakeWorld(dir)
  w.settings = () => ({ ...SETTINGS, 'tickets.sandbox': true }) as Settings
  const asked: string[] = []
  const tracker = w.tracker(configOf(w.env(), w.settings()))
  w.tracker = () => ({ ...tracker, assign: async () => (asked.push('assign'), { ok: true, value: null }), move: async () => (asked.push('move'), { ok: true, value: { status: 'In Progress' } }) }) as JiraTracker
  const fx = ticketsService(start(setup, prefs), w)
  await fx.refresh()
  const r = await fx.start(BOARD.unassigned[0], 'work', true)
  assert.deepEqual([r.isOk, asked, spawned], [false, [], []])
  assert.match(r.message, /sandboxed/)
})

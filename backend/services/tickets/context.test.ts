import assert from 'node:assert/strict'
import type { ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { Agent } from '../../agents/classify.ts'
import type { Settings } from '../../settings/catalog.ts'
import { type JiraTracker, type World, ticketsService } from './service.ts'
import { BOARD, prefsAt } from './fixtures.test.ts'
import { startModel as start } from './board.ts'

process.env.AGENT_HUB_PROMPTS = '/nonexistent/prompts'

const SETTINGS = { 'jira.board': '42', 'jira.boardName': 'Payments', 'jira.teamId': '', 'jira.cloudId': '', 'tickets.folder': '/work', 'tickets.showDone': false, 'tickets.handoff.skill': 'dominus:ticket-work', 'tickets.review.skill': 'dominus:review', 'tickets.test.skill': 'dominus:test' } as unknown as Settings
const ENV = { JIRA_SITE: 'https://acme.atlassian.net', JIRA_EMAIL: 'me@acme.test', JIRA_API_TOKEN: 'secret-token' }
const setup = { env: { JIRA_SITE: true, JIRA_EMAIL: true, JIRA_API_TOKEN: true, JIRA_TOKEN_KIND: false }, board: '42', boardName: 'Payments', mcp: true, check: { state: 'ok' as const, name: 'Me' } }
const prefs = prefsAt('/work')
const bgAgent = (id: string, title: string, jobId: string | null): Agent => ({ id, kind: 'bg', title, jobId, state: 'idle', pane: null, monitors: [] }) as unknown as Agent

function fakeWorld(dir: string) {
  const spawned: { args: readonly string[] }[] = []
  const tracker: JiraTracker = {
    id: 'jira',
    base: async () => 'https://acme.atlassian.net',
    me: async () => ({ ok: true, value: { id: 'me-1', name: 'Me' } }),
    board: async () => ({ ok: true, value: structuredClone(BOARD) }),
    boards: async () => ({ ok: true, value: [] }),
    details: async () => ({ ok: true, value: { description: 'Retry payouts that failed; see services/payouts.', components: ['payouts'], labels: [] } }),
    move: async () => ({ ok: true, value: { status: 'In Progress' } }),
    assign: async () => ({ ok: true, value: null }),
  }
  const w: World = {
    env: () => ENV,
    envSet: () => setup.env,
    envFile: join(dir, '.env'),
    home: join(dir, 'home'),
    settings: () => SETTINGS,
    setSetting: () => {},
    tracker: () => tracker,
    run: async () => ({ ok: true, out: '', err: '', exit: 0 }),
    spawn: (_cmd, args) => {
      spawned.push({ args })
      const child = new EventEmitter() as ChildProcess
      Object.assign(child, { stdout: new EventEmitter(), stderr: new EventEmitter(), unref: () => {} })
      setImmediate(() => child.emit('close', 0))
      return child
    },
    agents: () => [],
    claude: () => 'claude',
    plugin: () => true,
    skills: () => [],
    cacheFile: join(dir, 'cache.json'),
    linksFile: join(dir, 'links.json'),
    rulesFile: join(dir, 'rules.json'),
    now: () => 1_000_000,
    later: () => {},
  }
  return { w, spawned }
}

test('a note from the Start sheet goes into the prompt after the ticket facts, and a blank one adds nothing', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'tickets-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { w, spawned } = fakeWorld(dir)
  const s = start(setup, prefs)
  const fx = ticketsService(s, w)
  await fx.refresh()
  await fx.start(BOARD.unassigned[0], 'review', false, '  Look hardest at tenant isolation.\r\nSkip naming.  ')
  const lines = (spawned.at(-1)?.args.at(-1) ?? '').split('\n')
  assert.deepEqual(lines.slice(-5, -1), ['Folder: /work', 'Context from the user:', 'Look hardest at tenant isolation.', 'Skip naming.'])
  assert.ok(lines.at(-1)?.startsWith('From the hub: '))
  await fx.start(BOARD.unassigned[0], 'test', false, '   ')
  assert.ok(!(spawned.at(-1)?.args.at(-1) ?? '').includes('Context from the user:'))
})

test('every role gets a chip for each session on the ticket that has a transcript', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'tickets-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { w } = fakeWorld(dir)
  const s = start(setup, prefs)
  const fx = ticketsService(s, w)
  assert.deepEqual(fx.chips('ENG-1', 'review'), [])
  s.links['ENG-1'] = { work: { name: 'ENG-1-eng-1-title', at: 1, jobId: 'job-9' }, review: { name: 'ENG-1-review-eng-1-title', at: 1, jobId: 'job-10' } }
  s.agents = [bgAgent('sess-9', 'ENG-1-eng-1-title', 'job-9'), bgAgent('sess-10', 'ENG-1-review-eng-1-title', 'job-10')]
  assert.deepEqual(fx.chips('ENG-1', 'review'), [], 'no transcript found, no chip')
  w.transcript = a => `/home/me/.claude/projects/-work/${a.id}.jsonl`
  const chips = fx.chips('ENG-1', 'test')
  assert.deepEqual(
    chips.map(c => [c.id, c.label]),
    [
      ['worker-session', "Worker's session"],
      ['reviewer-session', "Reviewer's session"],
    ],
  )
  assert.match(chips[0].text, /^The worker's Claude session transcript is \/home\/me\/\.claude\/projects\/-work\/sess-9\.jsonl\. Read it/)
  assert.match(chips[1].text, /^The reviewer's Claude session transcript is .*sess-10\.jsonl\./)
})

test('an ended session still gets a chip, and a new agent of the same role is told it is the previous one', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'tickets-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { w } = fakeWorld(dir)
  w.transcript = a => `${a.cwd}/${a.id}.jsonl`
  const s = start(setup, prefs)
  const fx = ticketsService(s, w)
  s.links['ENG-1'] = { work: { name: 'ENG-1-eng-1-title', at: 1, jobId: 'job-9' } }
  assert.deepEqual(fx.chips('ENG-1', 'work'), [])
  const past = (link: { jobId?: string }) => (link.jobId === 'job-9' ? { id: 'sess-9', cwd: '/w/ENG-1' } : undefined)
  const [chip, ...rest] = fx.chips('ENG-1', 'work', past)
  assert.deepEqual(rest, [])
  assert.match(chip?.text ?? '', /^The previous worker's Claude session transcript is \/w\/ENG-1\/sess-9\.jsonl\./)
  assert.match(fx.chips('ENG-1', 'review', past)[0]?.text ?? '', /^The worker's Claude session transcript/)
})

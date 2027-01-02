import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import type { Agent } from '../../agents/classify.ts'
import type { Past } from '../../agents/history.ts'
import type { AgentdState } from '../../agents/tick.ts'
import type { HostResult } from '../../clients/forge/prs.ts'
import type { OpenSessionLinks } from './open-session-links.ts'
import { APP_PROJECT, pullUrl } from '../../../tests/fixtures/names.ts'
import type { LinkedPr, Opened } from '../../clients/forge/opened.ts'

const root = mkdtempSync(join(tmpdir(), 'session-links-daemon-'))
after(() => rmSync(root, { recursive: true, force: true }))
process.env.XDG_RUNTIME_DIR = root
process.env.XDG_STATE_HOME = root
process.env.AGENT_HUB_SETTINGS = join(root, 'settings.json')
process.env.AGENT_HUB_LOG_DIR ??= root
const { agentPrs } = await import('../monitors/agent-work.ts')
const { buildSnapshot } = await import('../../daemon/snapshot.ts')
const { openSessionLinks } = await import('./open-session-links.ts')

const url = (n: number) => pullUrl(n, APP_PROJECT)
const agent = (id: string, o: Partial<Agent> = {}) => ({ id, kind: 'bg', title: id, jobId: `job-${id}`, cwd: root, branch: '', repo: '', prompt: '', monitors: [], state: 'idle', since: 1, ...o }) as unknown as Agent
const past = (id: string, o: Partial<Past> = {}) => ({ id, jobId: `job-${id}`, title: id, cwd: root, branch: '', ticket: '', prompt: '', ...o }) as Past
const listed = (n: number) => [{ forge: 'gh', host: 'github.com', ok: false, prs: [{ forge: 'gh', host: 'github.com', repo: APP_PROJECT, number: n, url: url(n), title: 'Fix', head: 'x' }] }] as unknown as HostResult[]

type Started = { hosts?: HostResult[]; linked?: LinkedPr[]; projects?: string; opened?: Record<string, Opened[]>; tickets?: Record<string, string[]> }
function started(o: Started = {}) {
  const hosts = () => o.hosts ?? []
  let state: AgentdState | null = null
  const { prsOf, listedPrsOf, prOf } = agentPrs({ hosts, openedBy: id => o.opened?.[id] ?? [], reviewedBy: () => [], proposals: () => [] })
  const snapshot = () => buildSnapshot({ state, proposals: [], steppedAt: 0 }, { prsOf, listedPrsOf, prOf, openersOf: () => [], ticketsOf: () => o.tickets ?? {}, linksOf: id => links.ofAgent(id), closesOf: () => null })
  const links: OpenSessionLinks = openSessionLinks({ state: () => state, publish: () => {} }, { approved: { linkedTo: () => o.linked ?? [], version: () => '' }, links: () => ({}), hosts, prsOf, snapshot, projects: o.projects ?? root })
  const show = (...agents: Agent[]) => void (state = { at: 1, agents })
  const seen = () => {
    const { agents, families } = snapshot()
    return { prs: families.map(f => f.ref), tickets: agents[0].tickets, monitors: agents[0].pastMonitors.map(m => m.description) }
  }
  return { links, show, seen }
}

test('a session stopped and resumed under a new job keeps its PR, ticket and monitor after they ended', async () => {
  const one = started({ hosts: listed(4), opened: { s: [{ url: url(4), ticket: '', at: 1 }] }, tickets: { s: ['AB-1'] } })
  one.show(agent('s', { monitors: [{ key: 'k', task: 't', description: 'api logs', kind: 'log-watcher', command: '', state: 'watching', startedAt: 1, history: [], event: null }] as unknown as Agent['monitors'] }))
  await one.links.step()

  const two = started()
  two.show(agent('s', { jobId: 'job-new' }))
  assert.deepEqual(two.seen(), { prs: ['#4'], tickets: ['AB-1'], monitors: ['api logs'] })
  assert.deepEqual((await two.links.of(past('s'))).tickets, ['AB-1'], 'and its Past page has them too')
})

const projects = join(root, 'projects')
const dir = join(projects, root.replace(/[^a-zA-Z0-9]/g, '-'))
mkdirSync(dir, { recursive: true })
const line = (type: string, content: unknown) => JSON.stringify({ type, timestamp: '2026-12-01T10:00:00Z', message: { content } })
const arm = (id: string, description: string, command: string) => [
  line('assistant', [{ type: 'tool_use', id, name: 'Monitor', input: { description, command } }]),
  line('user', [{ type: 'tool_result', tool_use_id: id, content: `Monitor started (task ${id})` }]),
]

test('an older session, never saved, gets its links from approvals and its transcript, and keeps them when reopened', async () => {
  writeFileSync(join(dir, 'old.jsonl'), `${[...arm('m1', 'PR 8', `dominus-watch-pr ${url(8)}`), ...arm('m2', 'worker logs', 'tail -f x')].join('\n')}\n`)

  const one = started({ projects, linked: [{ url: url(7), title: 'Old', ticket: 'AB-7' }] })
  const old = past('old', { ticket: 'AB-6' })
  await one.links.carry(old)

  const two = started()
  two.show(agent('old', { jobId: 'job-new' }))
  const seen = two.seen()
  assert.deepEqual([seen.prs.sort(), seen.tickets, seen.monitors], [['#7', '#8'], ['AB-6', 'AB-7'], ['worker logs']])
})

test('other work gets its turn while the links of a long older session are read, and two who ask at once get the same', async () => {
  const long = Array.from({ length: 1200 }, (_, i) => line('user', `${i} ${'words '.repeat(1500)}`))
  writeFileSync(join(dir, 'long.jsonl'), `${[...arm('m3', 'web logs', 'tail -f y'), ...long].join('\n')}\n`)
  const { links } = started({ projects })
  let turns = 0
  let isDone = false
  const turn = () => {
    turns++
    if (!isDone) setImmediate(turn)
  }
  setImmediate(turn)
  const both = await Promise.all([links.of(past('long')), links.of(past('long'))])
  isDone = true
  assert.deepEqual(both.map(l => l.monitors.map(m => m.description)), [['web logs'], ['web logs']])
  assert.ok(turns >= 8, `${turns} turns for 10 MB`)
})

test('a /clear leaves an agent its PR, ticket and monitor, and a conversation reopened from before it takes them along', async () => {
  const one = started({ hosts: listed(5), opened: { c1: [{ url: url(5), ticket: '', at: 1 }] }, tickets: { c1: ['AB-5'] } })
  one.show(agent('c1', { monitors: [{ key: 'k', task: 't', description: 'web logs', kind: 'log-watcher', command: '', state: 'watching', startedAt: 1, history: [], event: null }] as unknown as Agent['monitors'] }))
  await one.links.step()
  const two = started()
  two.show(agent('c2', { jobId: 'job-c1', formerIds: ['c1'] }))
  assert.deepEqual(two.seen(), { prs: ['#5'], tickets: ['AB-5'], monitors: ['web logs'] })
  two.show(agent('c2', { jobId: 'job-c1' }), agent('c1', { jobId: 'job-new' }))
  assert.deepEqual(two.seen().tickets, [])
})

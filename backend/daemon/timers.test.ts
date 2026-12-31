import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, mock, test } from 'node:test'
import type { Agent } from '../agents/classify.ts'
import { type Clock, type DaemonBox, daemonBox, fakeClock, until } from '../../tests/daemon-box.ts'
import { PROJECT, pullUrl } from '../../tests/fixtures/names.ts'

const DRAFT = {
  provider: 'jira', board: { id: '42', name: 'Payments', project: 'ENG' }, ask: 'Limit the exports', repo: '', skill: '', images: [], createdAt: 1, updatedAt: 1, fields: {}, writers: 1, earlier: [],
  versions: [{ n: 1, by: 'agent', at: 1, title: '[api] Limit the exports', body: 'As a user' }],
}
const link = (jobId: string) => ({ name: jobId, at: 1, jobId })
const FILED = { ...DRAFT, id: 'dfiled1', state: 'filed', notes: [], writer: link('job-done'), closing: [link('job-done')], filed: { key: 'ENG-5', url: '', at: 1, attached: 0 } }
const NOTED = { ...DRAFT, id: 'dnoted1', state: 'ready', notes: [{ id: 'n1', at: 2, text: 'Say which exports' }], writer: link('job-gone'), closing: [] }
const PERIODS = [1000, 2000, 2000, 2000, 2000, 5000, 5000, 5000, 5000, 5000, 5000, 30_000, 60_000, 120_000, 300_000, 300_000]

let d: DaemonBox
let clock: Clock
let agents: Agent[] = []
let periods: number[] = []

const readJson = (path: string) => (existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null)
const monitorsFile = (name: string) => readJson(d.file('agent-hub', 'monitors', name))
const claude = (...args: string[]) => d.w.calls('claude-calls').some(c => args.every((a, i) => c.args[i] === a))
const forge = (part: RegExp) => d.w.calls('forge-calls').some(c => part.test(c.join(' ')))
const agent = (id: string): Agent => {
  const a = agents.find(x => x.id === id)
  assert.ok(a, `the world has no agent ${id}`)
  return a
}

before(async () => {
  clock = fakeClock()
  const started = mock.method(globalThis, 'setInterval')
  d = await daemonBox({
    settings: { 'monitors.githubPoll': 120 },
    rules: { 'github-merged-session-close': { isOn: true }, 'jira-filed-draft-close': { isOn: true } },
    prepare: w => {
      for (const x of [FILED, NOTED]) w.box.write(join(w.box.state, 'agent-hub', 'tickets', 'drafts', `${x.id}.json`), x)
    },
  })
  periods = started.mock.calls.map(c => Number(c.arguments[1]))
})
after(async () => {
  await d?.w.close()
})

test('building the routes starts each background job once, with its period', () => {
  assert.deepEqual(periods.toSorted((a, b) => a - b), PERIODS)
})

test('every second the sessions at work are saved, so an outage can be told from an end', async () => {
  agents = await d.look()
  assert.equal(readJson(d.file('agent-hub', 'in-work.json')), null)
  clock.pass(1000)
  await until(() => readJson(d.file('agent-hub', 'in-work.json')) !== null, 'the sessions in work saved')
  assert.deepEqual(Object.keys(readJson(d.file('agent-hub', 'in-work.json')).sessions).sort(), ['s-perm', 's-work'])
})

test('every two seconds a writer whose draft was filed is closed, and one with a note left unread is started again', async () => {
  clock.pass(2000)
  await until(() => claude('stop', 'job-done'), 'the filed draft’s writer stopped')
  await until(() => d.w.calls('claude-calls').some(c => c.args.at(-1)?.includes('revise draft dnoted1')), 'the draft’s writer started for its note')
})

test('every five seconds the running monitors and each session’s links are saved, and an ended monitor is closed', async () => {
  const mon = agent('s-mon')
  const over = { ...mon, id: 's-over', jobId: 'job-past', pane: null, state: 'idle', stateSince: 1, watcher: true, monitors: [], lastWatch: { ...mon.monitors[0], state: 'ended', endedAt: 1, event: { at: 1, tag: 'merged', line: '[merged] PR #77 merged' } } } as unknown as Agent
  d.show([...agents, over])
  clock.pass(5000)
  await until(() => monitorsFile('running.json') !== null, 'the running monitors saved')
  assert.deepEqual(Object.keys(monitorsFile('running.json').sessions), ['s-mon'])
  await until(() => monitorsFile('session-links.json') !== null, 'the session links saved')
  assert.match(JSON.stringify(monitorsFile('session-links.json')), /"s-mon":.*PR #77/)
  await until(() => claude('stop', 'job-past'), 'the ended monitor’s session stopped')
  await until(() => monitorsFile('closed-monitors.json') !== null, 'the closed monitor saved')
  assert.deepEqual(Object.keys(monitorsFile('closed-monitors.json').closed), ['s-over'])
})

test('once the PRs are read, the next five seconds save them for the merge clean-up', async () => {
  assert.deepEqual(monitorsFile('open-prs.json')?.hosts ?? [], [])
  assert.equal((await d.ask('GET', '/v1/prs?refresh=true')).status, 200)
  clock.pass(5000)
  await until(() => JSON.stringify(monitorsFile('open-prs.json')).includes(pullUrl(77)), 'the open PRs saved')
})

test('every half minute an approved retry whose run has ended goes out, once', async () => {
  const id = '2001-retry-late'
  const file = d.file('dominus', 'approvals', `${id}.json`)
  const pr = { key: `github.com/${PROJECT}#77`, url: pullUrl(77), host: 'github.com', project: PROJECT, number: 77, forge: 'github', repo: 'gizmo', ref: '#77' }
  writeFileSync(file, JSON.stringify({ id, kind: 'retry', status: 'scheduled', scheduled_by: 'user', at: 1, title: 'Retry unit', key: 'retry:6011', session: 's-mon', claude_session: 's-mon', pr, job: { id: '6011', name: 'unit', run_id: '601' } }))
  d.w.forgeSays('gh/repos_jd_gizmo_actions_runs_601.json', { id: 601, status: 'in_progress' })
  clock.pass(30_000)
  await until(() => forge(/actions\/runs\/601/), 'the run read')
  assert.equal(readJson(file).status, 'scheduled')
  d.w.forgeSays('gh/repos_jd_gizmo_actions_runs_601.json', { id: 601, status: 'completed' })
  clock.pass(30_000)
  await until(() => readJson(file).status !== 'scheduled', 'the scheduled retry ran')
  assert.equal(readJson(file).status, 'done', JSON.stringify(readJson(file).result))
  assert.equal(d.w.calls('forge-calls').filter(c => /jobs\/6011\/rerun/.test(c.join(' '))).length, 1)
})

test('what an agent was given for its tests is removed three minutes after the agent is gone, not before', async () => {
  const { TEST_ENV, openTestRun } = await import('../agents/test-env.ts')
  const run = openTestRun({ name: 'QA', values: [] })
  run.claim('job-gone')
  const dir = run.env[TEST_ENV] ?? ''
  clock.pass(60_000)
  clock.pass(60_000)
  assert.ok(existsSync(dir))
  clock.pass(60_000)
  assert.ok(!existsSync(dir))
})

test('your own pipelines are looked for every two minutes, main and the memory use every five, and the PRs as often as you set', async () => {
  const usage = d.file('agent-hub', 'usage')
  const reads = () => d.w.calls('forge-calls').filter(c => c.includes('graphql')).length
  const before = reads()
  clock.pass(300_000)
  await until(() => reads() > before, 'the PRs read again')
  await until(() => forge(/actions\/runs\?.*actor=/), 'your own runs read')
  await until(() => forge(/actions\/runs\?.*branch=main/), 'main’s runs read')
  await until(() => existsSync(usage) && readdirSync(usage).length > 0, 'the memory use saved')
})

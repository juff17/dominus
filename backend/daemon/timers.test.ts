import assert from 'node:assert/strict'
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import type { Agent } from '../agents/classify.ts'
import type { JobRunner } from '../core/jobs.ts'
import { type Clock, type DaemonBox, daemonBox, fakeClock, until } from '../../tests/daemon-box.ts'
import { PROJECT, pullUrl } from '../../tests/fixtures/names.ts'

const DRAFT = {
  provider: 'jira', board: { id: '42', name: 'Payments', project: 'ENG' }, ask: 'Limit the exports', repo: '', skill: '', images: [], createdAt: 1, updatedAt: 1, fields: {}, writers: 1, earlier: [],
  versions: [{ n: 1, by: 'agent', at: 1, title: '[api] Limit the exports', body: 'As a user' }],
}
const ATTACHED = { watch: { pipeline: true, comments: true, rebase: true, ping: false }, until: 'merged', model: '', effort: '', brief: '' }
const ARMING_MS = 180_000
const link = (jobId: string) => ({ name: jobId, at: 1, jobId })
const FILED = { ...DRAFT, id: 'dfiled1', state: 'filed', notes: [], writer: link('job-done'), closing: [link('job-done')], filed: { key: 'ENG-5', url: '', at: 1, attached: 0 } }
const NOTED = { ...DRAFT, id: 'dnoted1', state: 'ready', notes: [{ id: 'n1', at: 2, text: 'Say which exports' }], writer: link('job-gone'), closing: [] }
const PERIODS = {
  'balance load': 500,
  'limit agents': 3000,
  'read agents': 1000,
  publish: 1000,
  'follow sessions at work': 1000,
  'carry on': 1000,
  'check log watchers': 2000,
  'close filed writers': 2000,
  'wake draft writers': 2000,
  'end left dictations': 2000,
  'read prs': 5000,
  'resume monitors': 5000,
  'clean up merges': 5000,
  'close ended monitors': 5000,
  'follow ticket prs': 5000,
  'keep session links': 5000,
  'tell hand-backs': 5000,
  'check if idle': 5000,
  'run scheduled approvals': 30_000,
  'sweep test environments': 60_000,
  'take in late files': 60_000,
  'withdraw what watchers left': 60_000,
  'watch own pipelines': 120_000,
  'watch main': 300_000,
  'record usage': 300_000,
  'read chats for search': 600_000,
  'back up data': 3_600_000,
  'finish worktree removals': 3_600_000,
}

let d: DaemonBox
let clock: Clock
let agents: Agent[] = []
let runner: JobRunner

type SavedMonitors = { sessions: Record<string, unknown>; closed: Record<string, unknown>; hosts: unknown[] } & Record<string, { at: number }>
type SavedApproval = { status: string; result: unknown }
const monitorsFile = (name: string) => d.saved<SavedMonitors>('agent-hub', 'monitors', name)
const inWorkFile = () => d.saved<{ sessions: Record<string, unknown> } | null>('agent-hub', 'in-work.json')
const claude = (...args: string[]) => d.w.calls('claude-calls').some(c => args.every((a, i) => c.args[i] === a))
const forge = (part: RegExp) => d.w.calls('forge-calls').some(c => part.test(c.join(' ')))
const agent = (id: string): Agent => {
  const a = agents.find(x => x.id === id)
  assert.ok(a, `the world has no agent ${id}`)
  return a
}

before(async () => {
  clock = fakeClock()
  d = await daemonBox({
    settings: { 'monitors.githubPoll': 120 },
    rules: { 'github-merged-session-close': { isOn: true }, 'jira-filed-draft-close': { isOn: true } },
    prepare: w => {
      w.box.write(join(w.box.state, 'agent-hub', 'monitors', 'attached.json'), { [pullUrl(77)]: { ...ATTACHED, at: Date.now() } })
      for (const x of [FILED, NOTED]) w.box.write(join(w.box.state, 'agent-hub', 'tickets', 'drafts', `${x.id}.json`), x)
    },
  })
  const { jobRunner } = await import('../core/jobs.ts')
  runner = jobRunner(d.jobs(), (await import('../core/log.ts')).logger('jobs'))
  runner.start()
})
after(async () => {
  await runner?.stop(10_000)
  await d?.w.close()
})

test('dominusd has these background jobs, each with its period: a job that goes missing here has silently stopped', async () => {
  const { ownJobs } = await import('./own-jobs.ts')
  const own = ownJobs({ readAgents: async () => {}, publish: () => {}, checkIdle: () => {} })
  const all = [...d.jobs(), ...own]
  assert.deepEqual(Object.fromEntries(all.map(j => [j.name, j.everyMs])), PERIODS)
  assert.equal(all.length, Object.keys(PERIODS).length)
  assert.deepEqual(all.flatMap(j => (j.firstMs === undefined ? [] : [[j.name, j.firstMs]])), [['take in late files', 1000], ['back up data', 300_000], ['record usage', 10_000], ['finish worktree removals', 5000], ['read chats for search', 15_000], ['withdraw what watchers left', 0]])
  assert.deepEqual(all.flatMap(j => (j.isRested || j.wakeOn ? [[j.name, j.isRested, j.wakeOn]] : [])), [['read agents', true, ['changed']]])
})

test('every second the sessions at work are saved, so an outage can be told from an end', async () => {
  agents = await d.look()
  assert.equal(inWorkFile(), null)
  await clock.pass(1000)
  await until(() => inWorkFile() !== null, 'the sessions in work saved')
  assert.deepEqual(Object.keys(inWorkFile()?.sessions ?? {}).sort(), ['s-perm', 's-work'])
})

test('every two seconds a writer whose draft was filed is closed, and one with a note left unread is started again', async () => {
  await clock.pass(2000)
  await until(() => claude('stop', 'job-done'), 'the filed draft’s writer stopped')
  await until(() => d.w.calls('claude-calls').some(c => c.args.at(-1)?.includes('revise draft dnoted1')), 'the draft’s writer started for its note')
})

test('every five seconds the running monitors and each session’s links are saved, and an ended monitor is closed', async () => {
  const mon = agent('s-mon')
  const over = { ...mon, id: 's-over', jobId: 'job-past', pane: null, state: 'idle', stateSince: 1, watcher: true, monitors: [], lastWatch: { ...mon.monitors[0], state: 'ended', endedAt: 1, event: { at: 1, tag: 'merged', line: '[merged] PR #77 merged' } } } as unknown as Agent
  d.show([...agents, over])
  await clock.pass(5000)
  await until(() => monitorsFile('running.json') !== null, 'the running monitors saved')
  assert.deepEqual(Object.keys(monitorsFile('running.json').sessions), ['s-mon'])
  await until(() => monitorsFile('session-links.json') !== null, 'the session links saved')
  assert.match(JSON.stringify(monitorsFile('session-links.json')), /"s-mon":.*PR #77/)
  await until(() => claude('stop', 'job-past'), 'the ended monitor’s session stopped')
  await until(() => monitorsFile('closed-monitors.json') !== null, 'the closed monitor saved')
  assert.deepEqual(Object.keys(monitorsFile('closed-monitors.json').closed), ['s-over'])
})

test('a monitor you close is not resumed at the next start, and its PR may get a new one at once', async () => {
  assert.ok('s-mon' in monitorsFile('running.json').sessions)
  d.show(agents.map(a => (a.id === 's-mon' ? { ...a, lastWatch: undefined } : a)))
  const closedAt = Date.now()
  assert.ok(closedAt - monitorsFile('attached.json')[pullUrl(77)].at < ARMING_MS)
  assert.equal((await d.ask('POST', '/v1/agents/s-mon/close')).status, 200)
  assert.deepEqual(Object.keys(monitorsFile('running.json').sessions), [])
  assert.ok(closedAt - monitorsFile('attached.json')[pullUrl(77)].at >= ARMING_MS, 'its PR still counts as about to be watched')
  await clock.pass(5000)
  assert.deepEqual(Object.keys(monitorsFile('running.json').sessions), [], 'it was saved again while its session ends')
})

test('an agent you close is no longer kept as at work, or an outage would bring it back', async () => {
  const inWork = () => Object.keys(inWorkFile()?.sessions ?? {}).sort()
  assert.deepEqual(inWork(), ['s-perm', 's-work'])
  assert.equal((await d.ask('POST', '/v1/agents/s-work/close')).status, 200)
  d.show(agents.filter(a => a.id !== 's-work'))
  await clock.pass(1000)
  await until(() => !inWork().includes('s-work'), 'the closed agent forgotten')
  assert.deepEqual(inWork(), ['s-perm'])
})

test('once the PRs are read, the next five seconds save them for the merge clean-up', async () => {
  assert.deepEqual(monitorsFile('open-prs.json')?.hosts ?? [], [])
  assert.equal((await d.ask('POST', '/v1/prs/refresh?wait=true')).status, 200)
  await clock.pass(5000)
  await until(() => JSON.stringify(monitorsFile('open-prs.json')).includes(pullUrl(77)), 'the open PRs saved')
})

test('every half minute an approved retry whose run has ended goes out, once', async () => {
  const id = '2001-retry-late'
  const place = ['dominus', 'approvals', `${id}.json`]
  const pr = { key: `github.com/${PROJECT}#77`, url: pullUrl(77), host: 'github.com', project: PROJECT, number: 77, forge: 'github', repo: 'gizmo', ref: '#77' }
  d.save({ id, kind: 'retry', status: 'scheduled', scheduled_by: 'user', at: 1, title: 'Retry unit', key: 'retry:6011', session: 's-mon', claude_session: 's-mon', pr, job: { id: '6011', name: 'unit', run_id: '601' } }, ...place)
  d.w.forgeSays('gh/repos_jd_gizmo_actions_runs_601.json', { id: 601, status: 'in_progress' })
  await clock.pass(30_000)
  await until(() => forge(/actions\/runs\/601/), 'the run read')
  assert.equal(d.saved<SavedApproval>(...place).status, 'scheduled')
  d.w.forgeSays('gh/repos_jd_gizmo_actions_runs_601.json', { id: 601, status: 'completed' })
  await clock.pass(30_000)
  await until(() => d.saved<SavedApproval>(...place).status !== 'scheduled', 'the scheduled retry ran')
  assert.equal(d.saved<SavedApproval>(...place).status, 'done', JSON.stringify(d.saved<SavedApproval>(...place).result))
  assert.equal(d.w.calls('forge-calls').filter(c => /jobs\/6011\/rerun/.test(c.join(' '))).length, 1)
})

test('what an agent was given for its tests is removed three minutes after the agent is gone, not before', async () => {
  const { TEST_ENV, openTestRun } = await import('../agents/test-env.ts')
  const run = openTestRun({ name: 'QA', values: [] })
  run.claim('job-gone')
  const dir = run.env[TEST_ENV] ?? ''
  await clock.pass(60_000)
  await clock.pass(60_000)
  assert.ok(existsSync(dir))
  await clock.pass(60_000)
  assert.ok(!existsSync(dir))
})

test('your own pipelines are looked for every two minutes, main and the memory use every five, and the PRs as often as you set', async () => {
  const usage = d.file('agent-hub', 'usage')
  const reads = () => d.w.calls('forge-calls').filter(c => c.includes('graphql')).length
  const before = reads()
  await clock.pass(300_000)
  await until(() => reads() > before, 'the PRs read again', () => clock.pass(5000))
  await until(() => forge(/actions\/runs\?actor=\S*per_page=20\b/), 'your own runs read', () => clock.pass(60_000))
  await until(() => forge(/actions\/runs\?.*branch=main/), 'main’s runs read', () => clock.pass(60_000))
  await until(() => existsSync(usage) && readdirSync(usage).length > 0, 'the memory use saved', () => clock.pass(300_000))
})

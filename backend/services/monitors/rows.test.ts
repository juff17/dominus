import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { GITLAB_HOST, LOGIN, PROJECT, pullUrl, TEAM_PROJECT } from '../../../tests/fixtures/names.ts'

process.env.AGENT_HUB_SETTINGS = '/nonexistent/agent-hub/settings.json'

const { babysitting, monitorFor, monitorUrl, refLabel, roleCounts, runRows, hitsIn } = await import('./rows.ts')
const { parsePrUrl } = await import('../../core/pr-url.ts')
const { sameUrl } = await import('../../core/pr-label.ts')
const { monitorsOf } = await import('../../agents/board.ts')
const { parseGithub } = await import('../../clients/forge/prs.ts')
type Agent = import('../../agents/classify.ts').Agent
type HostResult = import('../../clients/forge/prs.ts').HostResult
type Proposal = import('../../agents/proposals.ts').Proposal

const FIXTURES = join(import.meta.dirname, '../../../tests/fixtures/forge')
const NOW = Date.UTC(2026, 10, 11, 12)
const UNIT: Record<string, number> = { s: 1e3, m: 60e3, h: 3600e3, d: 86400e3 }
const fixture = (name: string, iso = false): unknown =>
  JSON.parse(readFileSync(join(FIXTURES, name), 'utf8'), (_, v) => {
    const m = typeof v === 'string' ? /^@-([\d.]+)([smhd])$/.exec(v) : null
    if (!m) return v
    const at = NOW - Number(m[1]) * UNIT[m[2]]
    return iso ? new Date(at).toISOString() : at
  })
const agents = (fixture('agents.json') as { agents: Agent[] }).agents
const gh = parseGithub(fixture('gh-graphql.json', true), 'github.com')!
const hosts: HostResult[] = [{ forge: 'gh', host: 'github.com', me: gh.me, at: NOW, ms: 1, prs: gh.prs, ok: true }]
const proposals = (fixture('proposals.json') as { proposals: Proposal[] }).proposals
const byId = (id: string): Proposal => proposals.find(p => p.id.endsWith(id)) as Proposal

test('a PR’s address: GitHub and GitLab, and its name in a row', () => {
  assert.deepEqual(parsePrUrl(pullUrl(77)), { forge: 'gh', host: 'github.com', repo: PROJECT, number: 77 })
  assert.deepEqual(parsePrUrl('https://gitlab.example.com/platform/api/-/merge_requests/512#note_1'), { forge: 'gl', host: GITLAB_HOST, repo: TEAM_PROJECT, number: 512 })
  assert.equal(parsePrUrl('https://example.com/nothing'), null)
  assert.equal(refLabel('gh', PROJECT, 77, LOGIN), 'gizmo #77')
  assert.equal(refLabel('gl', TEAM_PROJECT, 512, LOGIN), 'platform/api !512')
  assert.equal(sameUrl('HTTP://GitHub.com/jd/gizmo/pull/77/'), pullUrl(77))
})

test('the PR a monitor watches: watch_pr.py’s argument, else its session’s first prompt', () => {
  const m = { kind: 'pr-babysit', command: "python3 -u watch_pr.py 'https://github.com/a/b/pull/1' -C /x", agent: { prompt: '' } }
  assert.equal(monitorUrl(m), 'https://github.com/a/b/pull/1')
  assert.equal(monitorUrl({ ...m, command: 'python3 other.py', agent: { prompt: '/pr-babysit https://github.com/a/b/pull/2.' } }), 'https://github.com/a/b/pull/2')
  assert.equal(monitorUrl({ ...m, kind: 'log-watcher' }), '')
  assert.equal(monitorUrl({ ...m, kind: 'sleep', command: 'sleep 60', agent: { prompt: '/dominus:pr-babysit https://github.com/a/b/pull/3' } }), 'https://github.com/a/b/pull/3')
})

test('who babysits a PR: a live babysit session, armed or not, until its watch says the PR is done', () => {
  const url = 'https://github.com/a/b/pull/4'
  const mon = (tag: string, state = 'ended', startedAt = 1) => ({ state, startedAt, event: { line: '', tag, at: startedAt } }) as unknown as Agent['monitors'][number]
  const a = (o: Partial<Agent> = {}) => ({ prompt: `/dominus:pr-babysit ${url} Attach options: watch pipeline.`, monitors: [], ...o }) as Agent
  assert.deepEqual(babysitting([a()]), [url])
  assert.deepEqual(babysitting([a({ monitors: [mon('push')] })]), [url])
  assert.deepEqual(babysitting([a({ monitors: [mon('merged')] })]), [])
  assert.deepEqual(babysitting([a({ monitors: [mon('unwatched', 'ended', 1), mon('watch', 'watching', 2)] })]), [url])
  assert.deepEqual(babysitting([a({ stopped: true }), a({ failed: true }), a({ prompt: 'fix the tests' })]), [])
})

test('a PR watch that ended stays ended once its row is gone from the list, and the gap before a re-arm still counts', () => {
  const url = pullUrl(78)
  const a = (tag: string, reason: string, o: Partial<Agent> = {}) =>
    ({ prompt: `/dominus:pr-babysit ${url}`, monitors: [], lastWatch: { kind: 'pr-babysit', command: `dominus-watch-pr ${url}`, event: { line: '', tag, at: 1 }, endedAt: 2, reason }, ...o }) as unknown as Agent
  for (const tag of ['auth', 'setup', 'unwatched', 'merged']) assert.deepEqual(babysitting([a(tag, 'stream ended')]), [], tag)
  assert.deepEqual(babysitting([a('pipeline', 'stopped')]), [], 'its agent stopped it')
  assert.deepEqual(babysitting([a('pipeline', 'expired')]), [url], 'about to be armed again')
  const live = { state: 'watching', startedAt: 3, event: null } as unknown as Agent['monitors'][number]
  assert.deepEqual(babysitting([a('auth', 'stream ended', { monitors: [live] })]), [url], 'armed again')
})

test('Running: Needs you, then Watching with stale last, then Ended, the latest first; named from the PR list when it has the PR', () => {
  const rows = runRows(agents, hosts)
  assert.deepEqual(
    rows.map(r => [r.group, r.m.state, r.kind, r.forge, r.target]),
    [
      ['needs', 'action', 'pr', 'gl', 'ci-demo !128'],
      ['needs', 'action', 'pr', 'gh', 'gizmo #77'],
      ['watching', 'watching', 'pr', 'gh', 'jigsaw #9'],
      ['watching', 'watching', 'logs', '', 'staging-1 payments 500s on /v2/export'],
      ['watching', 'stale', 'logs', '', 'prod-1 worker OOM kills'],
      ['ended', 'ended', 'pr', 'gh', 'dot-demo #41'],
    ],
  )
  assert.equal(rows[1].pr?.title, 'Retry the sync job')
  assert.equal(rows[0].pr, null, 'GitLab isn’t in this list, so the name comes from the address')
})

test('Running’s filter: every word somewhere, the name lit', () => {
  const rows = runRows(agents, hosts, 'GIZMO')
  assert.deepEqual(
    rows.map(r => [r.target, r.hit]),
    [['gizmo #77', [0, 1, 2, 3, 4]]],
  )
  assert.deepEqual(
    runRows(agents, hosts, 'oom').map(r => r.target),
    ['prod-1 worker OOM kills'],
  )
  assert.deepEqual(runRows(agents, hosts, 'retry sync').map(r => r.target), ['gizmo #77'], 'the PR’s title counts')
})

test('PRs by role, drafts left out when asked; where a filter’s words hit', () => {
  const drafts: HostResult[] = [{ ...hosts[0], prs: [{ ...gh.prs[0], draft: true, createdAt: NOW }, ...gh.prs.slice(1)] }]
  assert.deepEqual(roleCounts(drafts, false), { mine: 3, reviewer: 1 })
  assert.deepEqual(hitsIn('Rate-limit', ['limit', 'zz']), [5, 6, 7, 8, 9])
})

test('a proposal waits under its session’s monitor: by its Claude session, else its tab pane', () => {
  const monitors = monitorsOf(agents)
  assert.equal(monitorFor(byId('retry-ci'), agents, monitors)?.key, 's-ci:t1')
  const byPane: Proposal = { id: 'x', kind: 'reply', status: 'pending', pane: '%7' }
  assert.equal(monitorFor(byPane, agents, monitors)?.agent.id, 's-logs')
  assert.equal(monitorFor({ ...byPane, tmux: '/tmp/tmux-1000/layout,1,0' }, agents, monitors), null)
  assert.equal(monitorFor(byId('retry-gone'), agents, monitors), null)
})

test('of a session’s monitors, the one watching the proposal’s PR, else its pr-babysit one', () => {
  const two: Agent = {
    ...agents[0],
    monitors: [
      { ...agents[0].monitors[0], key: 's-gizmo:t0', kind: 'log-watcher', command: 'tail -f x' },
      { ...agents[0].monitors[0], key: 's-gizmo:t2', command: 'python3 watch_pr.py https://github.com/jd/gizmo/pull/78' },
      agents[0].monitors[0],
    ],
  }
  const monitors = monitorsOf([two])
  assert.equal(monitorFor(byId('push-gizmo'), [two], monitors)?.key, 's-gizmo:t1')
  assert.equal(monitorFor({ ...byId('push-gizmo'), pr: {} }, [two], monitors)?.key, 's-gizmo:t2', 'no PR: the first pr-babysit one')
})

test('Running with proposals: what waits moves a monitor to Needs you, an ended one stays under Ended, and one with no session gets a row', () => {
  const rows = runRows(agents, hosts, '', proposals)
  assert.deepEqual(
    rows.map(r => [r.group, r.target, r.waits.map(p => p.id), r.standIn ?? '']),
    [
      ['needs', 'ci-demo !128', ['1002-reply-ci', '1003-retry-ci'], ''],
      ['needs', 'gizmo #77', ['1001-push-gizmo'], ''],
      ['needs', 'notes #3', ['1005-retry-gone'], 'gone'],
      ['watching', 'jigsaw #9', [], ''],
      ['watching', 'staging-1 payments 500s on /v2/export', [], ''],
      ['watching', 'prod-1 worker OOM kills', [], ''],
      ['ended', 'dot-demo #41', ['1004-reply-dot'], ''],
    ],
  )
  const gone = rows[2]
  assert.deepEqual([gone.url, gone.forge, gone.pr?.title, gone.m.agent.id, gone.match], ['https://github.com/jd/notes/pull/3', 'gh', gh.prs.find(p => p.number === 3)?.title, '', []])
  assert.deepEqual(
    runRows(agents, hosts, 'lint', proposals).map(r => r.target),
    ['notes #3'],
    'the filter reads a stand-in’s proposals',
  )
})

test('a hand-back shows under its monitor and is never counted; one from a session with no monitor gets a row of its own, under way', () => {
  const handed: Proposal = { ...byId('push-gizmo'), id: '1009-move-gizmo', kind: 'move', status: 'handed', result: { message: 'Approved: the session moves its commits' } }
  const rows = runRows(agents, hosts, '', [...proposals, handed])
  const gizmo = rows.find(r => r.target === 'gizmo #77')
  assert.deepEqual([gizmo?.waits.map(p => p.id), gizmo?.handed.map(p => p.id)], [['1001-push-gizmo'], ['1009-move-gizmo']])
  const tester = agents.map(a => (a.id === 's-dot' ? { ...a, monitors: [] } : a))
  const only = runRows(tester, hosts, '', [{ ...handed, claude_session: 's-dot', pr: {} }]).find(r => r.standIn)
  assert.equal(only?.group, 'watching')
  assert.equal(only?.standIn, 'handed')
  assert.equal(only?.waits.length, 0)
})

test('an ended monitor that left keeps its proposals in reach while its session is there', () => {
  const left = agents.map(a => (a.id === 's-dot' ? { ...a, monitors: [] } : a))
  const row = runRows(left, hosts, '', proposals).find(r => r.key === 'left:s-dot')
  assert.deepEqual([row?.group, row?.standIn, row?.target, row?.m.agent.id, row?.m.state], ['needs', 'left', 'dot-demo #41', 's-dot', 'action'])
})

test('a PR link whose project leads elsewhere is no PR', () => {
  for (const url of ['https://github.com/a/../b/pull/1', 'https://github.com/a/b%2F..%2Fc/pull/1', `https://github.com/a/${'b'.repeat(5000)}/pull/1`]) assert.equal(parsePrUrl(url), null)
})

test('a PR link whose number is too big to hold exactly is no PR', () => {
  for (const n of ['9007199254740993', '9'.repeat(400)]) for (const url of [`https://github.com/jd/gizmo/pull/${n}`, `https://gitlab.example.com/platform/api/-/merge_requests/${n}`]) assert.equal(parsePrUrl(url), null, url)
})

test('who watches a pipeline: a session by its link until its watch ends, or by a branch until it has picked one', () => {
  const link = 'https://gitlab.com/acme/api/-/pipelines/5'
  const a = (target: string, tag?: string) => ({ prompt: `/dominus:pr-babysit ${target}`, monitors: [], ...(tag === undefined ? {} : { lastWatch: { kind: 'pr-babysit', command: '', event: { line: '', tag, at: 1 }, endedAt: 1 } }) }) as unknown as Agent
  assert.deepEqual(babysitting([a(link), a('gitlab.com/acme/api@main')]), [link, 'gitlab.com/acme/api@main'])
  assert.deepEqual(babysitting([a(link, 'stage')]), [link])
  assert.deepEqual(babysitting([a(link, 'pipeline'), a('gitlab.com/acme/api@main', 'watch')]), [])
})

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import type { SavedHandoff } from '../server/module.ts'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import type { Agent } from '../agents/classify.ts'
import { type DaemonBox, daemonBox, until } from '../../tests/daemon-box.ts'
import { PROJECT, pullUrl } from '../../tests/fixtures/names.ts'

let d: DaemonBox
let agents: Agent[]

const agent = (id: string): Agent => {
  const a = agents.find(x => x.id === id)
  assert.ok(a, `the world has no agent ${id}`)
  return a
}
const refused = async (method: string, path: string, o: Parameters<DaemonBox['refusal']>[2], expected: [number, string]) => {
  const p = await d.refusal(method, path, o)
  assert.deepEqual([p.status, p.errors[0]?.field ?? p.type], expected, `${method} ${path} ${JSON.stringify(o?.body ?? {})}: ${p.message}`)
}
const get = async <T>(path: string, caller?: Agent): Promise<T> => (await d.ask('GET', path, { caller })).json as T

before(async () => {
  d = await daemonBox({ rules: { 'github-opened-me-monitor': { isOn: true } } })
  agents = await d.look()
  await d.ask('POST', '/v1/prs/refresh?wait=true')
})
after(async () => {
  await d?.w.close()
})

type Prs = { hosts: { host: string; isOk: boolean }[]; prs: { url: string; monitorKey: string | null; gitlab?: unknown; mark?: unknown }[] }
type Pipes = { pipelines: { key: string; ref: string; gates: { key: string; isSkipped?: true }[] }[]; waiting: number; dismissed: string[] }

test('PRs: each says which monitor watches it, and the reader’s own bookkeeping stays inside', async () => {
  const { hosts, prs } = await get<Prs>('/v1/prs')
  assert.deepEqual(hosts.map(h => [h.host, h.isOk]).sort(), [['github.com', true], ['gitlab.example.com', true]])
  const watched = prs.filter(p => p.monitorKey)
  assert.deepEqual(watched.map(p => p.url), [pullUrl(77)])
  assert.match(watched[0].monitorKey ?? '', /s-mon/)
  assert.deepEqual(prs.filter(p => 'gitlab' in p || 'mark' in p), [])
})

test('PRs: a monitor starts only for a listed PR that has none, with options it knows', async () => {
  const start = (body: object, expected: [number, string]) => refused('POST', '/v1/monitors', { body }, expected)
  await start({}, [422, 'prUrls'])
  await start({ prUrls: [pullUrl(999)] }, [404, 'not-found'])
  await start({ prUrls: [pullUrl(77)] }, [409, 'watched'])
  await start({ prUrls: [pullUrl(77)], until: 'never' }, [422, 'until'])
  await start({ prUrls: [pullUrl(77)], watch: { pipeline: 'yes' } }, [422, 'watch.pipeline'])
  await start({ prUrls: [pullUrl(77)], model: 'gpt' }, [422, 'model'])
})

test('monitors: one that is gone can’t be stopped, and a target that is no pipeline can’t be watched', async () => {
  const { monitors } = await get<{ monitors: { agentId: string; kind: string }[] }>('/v1/monitors')
  assert.deepEqual(monitors.map(m => [m.agentId, m.kind]), [['s-mon', 'pr']])
  await refused('POST', '/v1/monitors/gone/stop', {}, [404, 'not-found'])
  await refused('POST', '/v1/monitors', { body: { target: 'a\nb' } }, [422, 'target'])
})

test('pipelines: a dismissed pipeline comes back when asked', async () => {
  const at = async () => get<Pipes>('/v1/pipelines')
  const gated = (await at()).pipelines.find(p => p.gates.length)
  assert.ok(gated)
  const key = encodeURIComponent(gated.key)
  const mark = (isDismissed: boolean) => d.ask('PUT', `/v1/pipelines/${key}/marks`, { body: { isDismissed } })
  assert.equal((await mark(true)).status, 204)
  assert.ok(!(await at()).pipelines.some(p => p.key === gated.key))
  assert.equal((await mark(false)).status, 204)
  assert.ok((await at()).pipelines.some(p => p.key === gated.key))
  await refused('POST', `/v1/pipelines/${key}/actions`, { body: { action: 'run', gateKey: 'none' } }, [404, 'not-found'])
  await refused('GET', '/v1/pipelines/none/jobs', {}, [404, 'not-found'])
})

test('approvals: only a waiting one is approved or rejected, and only an “always” that a rule covers is kept', async () => {
  await refused('POST', '/v1/proposals/none/approve', {}, [404, 'not-found'])
  await refused('POST', '/v1/proposals/1005-jira-handed/approve', {}, [409, 'already-settled'])
  await refused('POST', '/v1/proposals/1005-jira-handed/reject', {}, [409, 'already-settled'])
  await refused('POST', '/v1/proposals/1001-push-gizmo/approve', { body: { always: 'yes' } }, [422, 'always'])
  assert.equal((await d.ask('POST', '/v1/proposals/1004-push-fail/reject')).status, 200)
  await refused('POST', '/v1/proposals/1004-push-fail/approve', {}, [409, 'already-settled'])
})

test('approvals: a push shows its commits and its diff, whose files can be marked as viewed', async () => {
  const full = await get<{ push: { branch: string; commits: { subject: string }[] }; comment: unknown }>('/v1/proposals/1001-push-gizmo')
  assert.deepEqual([full.push.branch, full.push.commits.map(c => c.subject), full.comment], ['jd/sync-retry', ['Log the retry', 'Retry the sync once'], null])
  const files = async () => (await get<{ files: { path: string; viewed: boolean }[] }>('/v1/proposals/1001-push-gizmo/diff')).files.map(f => [f.path, f.viewed])
  assert.deepEqual(await files(), [['log.js', false], ['sync.js', false]])
  assert.equal((await d.ask('PUT', '/v1/proposals/1001-push-gizmo/viewed', { body: { path: 'log.js' } })).status, 200)
  assert.deepEqual(await files(), [['log.js', true], ['sync.js', false]])
  await refused('PUT', '/v1/proposals/1001-push-gizmo/viewed', { body: { path: 'other.js' } }, [422, 'not-changed'])
  await refused('GET', '/v1/proposals/1001-push-gizmo/diff?commit=main', {}, [422, 'commit'])
  await refused('GET', '/v1/proposals/1003-retry/diff', {}, [422, 'no-diff'])
  await refused('GET', '/v1/proposals/1001-push-gizmo/images/0', {}, [404, 'not-found'])
  assert.equal((await d.ask('GET', '/v1/proposals/1005-jira-handed/images/0')).type, 'image/png')
})

test('approvals: only an agent proposes, only with the fields its kind has, and it sees and withdraws only its own', async () => {
  const mon = agent('s-mon')
  const work = agent('s-work')
  await refused('POST', '/v1/proposals', { body: { kind: 'notice' } }, [403, 'unknown-caller'])
  await refused('POST', '/v1/proposals', { caller: work, body: { kind: 'follow' } }, [422, 'kind'])
  await refused('POST', '/v1/proposals', { caller: work, body: { kind: 'general', prUrl: pullUrl(77), body: 'x', lease: 'y' } }, [422, 'lease'])
  const ids = async (a: Agent) => (await get<{ proposals: { id: string }[] }>('/v1/proposals', a)).proposals.map(p => p.id).sort()
  assert.deepEqual(await ids(mon), ['1001-push-gizmo', '1002-reply-ci', '1003-retry', '1006-comment-gizmo', '1007-comment-ci'])
  assert.deepEqual(await ids(work), [])
  await refused('POST', '/v1/proposals/1002-reply-ci/withdraw', { caller: work }, [404, 'not-found'])
  await refused('GET', '/v1/proposals/1002-reply-ci', { caller: work }, [404, 'not-found'])
  await refused('POST', '/v1/proposals/1002-reply-ci/self-approve', { caller: mon }, [403, 'policy'])
  assert.equal((await d.ask('POST', '/v1/proposals/1002-reply-ci/withdraw', { caller: mon })).status, 204)
  assert.ok(!(await ids(mon)).includes('1002-reply-ci'))
})

test('approvals: a settled one is in the history', async () => {
  const isListed = async () => JSON.stringify(await get('/v1/approval-history')).includes('1006-comment-gizmo')
  assert.equal(await isListed(), false)
  assert.equal((await d.ask('POST', '/v1/proposals/1006-comment-gizmo/approve?wait=true')).status, 200)
  assert.equal(await isListed(), true)
})

test('approvals: an agent reads its own settled one long after, and no other agent’s, also not one from a terminal it has now', async () => {
  const mine = { id: '0100-reply-old', kind: 'reply', status: 'done', at: 1, title: 'Reply', session: 's-mon', claude_session: 's-mon', body: 'Cached', result: { ok: true, message: 'Posted', at: 2 }, tries: [{ outcome: 'done', settledAt: 2 }] }
  d.save(mine, 'dominus', 'approvals-settled', '0100-reply-old.json')
  d.save({ ...mine, id: '0101-reply-failed', status: 'failed' }, 'dominus', 'approvals-settled', '0101-reply-failed.json')
  const read = await get<{ status: string; body: string }>('/v1/proposals/0100-reply-old', agent('s-mon'))
  assert.deepEqual([read.status, read.body], ['done', 'Cached'])
  await refused('GET', '/v1/proposals/0100-reply-old', { caller: agent('s-work') }, [404, 'not-found'])
  await refused('GET', '/v1/proposals/0101-reply-failed', { caller: agent('s-mon') }, [404, 'not-found'])
  await refused('POST', '/v1/proposals/0100-reply-old/approve', {}, [409, 'already-settled'])
  const past = async (a: Agent) => (await get<{ approvals: { id: string }[] }>('/v1/approval-history?q=0100-reply-old', a)).approvals.length
  assert.deepEqual([await past(agent('s-mon')), await past(agent('s-work'))], [1, 0])
  await refused('GET', '/v1/approval-history?before=soon', {}, [422, 'before'])
})

test('drafts: the writer saves versions, the user edits and files, and each is refused the other’s part', async () => {
  const mon = agent('s-mon')
  const written = { title: '[api] Limit the exports', body: 'As a user' }
  await refused('POST', '/v1/tickets/session-drafts', { body: written }, [403, 'unknown-caller'])
  await refused('POST', '/v1/tickets/session-drafts', { caller: mon, body: { title: 'x' } }, [422, 'body'])
  assert.equal((await d.ask('POST', '/v1/tickets/refresh?wait=true')).status, 200)
  const made = await d.ask('POST', '/v1/tickets/session-drafts', { caller: mon, body: written })
  const { id, version, state } = made.json as { id: string; version: number; state: string }
  assert.deepEqual([made.status, version, state], [201, 1, 'ready'])
  await refused('GET', '/v1/tickets/drafts', { caller: mon }, [403, 'forbidden'])
  await refused('PUT', `/v1/tickets/drafts/${id}`, { caller: mon, body: { version: 1, title: 'x' } }, [403, 'forbidden'])
  await refused('GET', `/v1/tickets/drafts/${id}`, { caller: agent('s-work') }, [404, 'not-found'])
  await refused('PUT', `/v1/tickets/drafts/${id}`, { body: { version: 7, title: 'x' } }, [409, 'stale'])
  await refused('PUT', `/v1/tickets/drafts/${id}`, { body: { title: 'x' } }, [422, 'version'])
  await refused('PUT', `/v1/tickets/drafts/${id}`, { body: { version: 1, fields: { points: 3 } } }, [422, 'fields.points'])
  const edited = (await d.ask('PUT', `/v1/tickets/drafts/${id}`, { body: { version: 1, title: '[api] Cap the exports' } })).json as { title: string; version: number }
  assert.deepEqual([edited.title, edited.version], ['[api] Cap the exports', 2])
  await refused('POST', `/v1/tickets/drafts/${id}/versions`, { caller: mon, body: { ...written, version: 1 } }, [409, 'stale'])
  await refused('POST', `/v1/tickets/drafts/${id}/notes`, { body: { text: 'x'.repeat(4001) } }, [422, 'text'])
  await refused('GET', `/v1/tickets/drafts/${id}/versions/9`, {}, [404, 'not-found'])
  await refused('GET', '/v1/tickets/drafts/nope', {}, [404, 'not-found'])
  assert.equal((await d.ask('DELETE', `/v1/tickets/drafts/${id}`)).status, 204)
  await refused('GET', `/v1/tickets/drafts/${id}`, {}, [404, 'not-found'])
})

test('logs: a search names a place it can read, levels it knows and a time, and only a logs agent is let in without one', async () => {
  await refused('GET', '/v1/logs/search', {}, [422, 'place'])
  await refused('GET', '/v1/logs/search?place=docker/x&level=loud', {}, [422, 'level'])
  await refused('GET', '/v1/logs/search?place=docker/x&from=soon', {}, [422, 'from'])
  await refused('GET', `/v1/logs/search?place=docker/x&q=${'x'.repeat(501)}`, {}, [422, 'q'])
  await refused('GET', '/v1/logs/search?place=docker/x&selection=gone', {}, [404, 'not-found'])
  await refused('GET', '/v1/logs/search?place=docker/x&selection=gone', { caller: agent('s-work') }, [403, 'forbidden'])
  await refused('GET', '/v1/logs/context', { caller: agent('s-work') }, [403, 'forbidden'])
  await refused('POST', '/v1/logs/selections', { body: { refs: [] } }, [422, 'refs'])
  await refused('PUT', '/v1/logs/chats/docker/view', { body: { panes: [{ place: 'docker/x', time: { mode: 'range' } }] } }, [422, 'panes[0].time.from'])
  await refused('PUT', '/v1/logs/chats/docker/view', { body: { panes: [{ place: 'docker/x', time: { mode: 'later' } }] } }, [422, 'panes[0].time.mode'])
  assert.equal((await d.ask('PUT', '/v1/logs/chats/docker/view', { body: { panes: [{ place: 'docker/x' }] } })).status, 204)
})

test('log watchers and reports: a watcher ends in the future, and only its own agent reports', async () => {
  await refused('POST', '/v1/watchers', { body: { prompt: 'watch it', until: 1 } }, [422, 'until'])
  await refused('POST', '/v1/watchers', { body: { prompt: 'watch it', selection: 'gone' } }, [409, 'gone'])
  await refused('POST', '/v1/reports', { caller: agent('s-work'), body: { kind: 'worth_knowing', title: 'x', why: 'y' } }, [403, 'forbidden'])
  await refused('PATCH', '/v1/watchers/none', { body: { name: 'x' } }, [404, 'not-found'])
  await refused('PATCH', '/v1/reports/none', { body: { state: 'done' } }, [404, 'not-found'])
  assert.deepEqual(await get('/v1/reports'), { reports: [] })
})

test('what an agent hands over with its push is kept for the PR’s monitor once you approve the push', async () => {
  const place = ['dominus', 'approvals', '1001-push-gizmo.json']
  const text = 'Retries stay at 7, because the vendor asked for it.'
  d.save({ ...d.saved<object>(...place), handoff: text }, ...place)
  const said = (await d.ask('POST', '/v1/proposals/1001-push-gizmo/approve?wait=true')).json as { isOk: boolean; message: string }
  assert.equal(said.isOk, true, said.message)
  const [kept] = d.saved<Record<string, SavedHandoff[]>>('agent-hub', 'monitors', 'handoffs.json')[pullUrl(77)]
  assert.deepEqual([kept.text, kept.session, kept.isOpening], [text, 's-mon', false])
})

function committed(branch: string): { dir: string; base: string; head: string } {
  const dir = join(d.w.root, 'projects', 'gizmo', '.claude', 'worktrees', 'limit-exports')
  const git = (...args: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim()
  execFileSync('git', ['-C', join(d.w.root, 'projects', 'gizmo'), 'worktree', 'add', '-q', '-b', branch, dir, 'main'])
  const base = git('rev-parse', 'HEAD')
  writeFileSync(join(dir, 'limit.js'), 'export const limit = 100\n')
  git('add', '.')
  git('commit', '-qm', 'Limit the exports')
  return { dir, base, head: git('rev-parse', 'HEAD') }
}

test('a PR just opened is read, and gets its monitor when a rule asks for one', async () => {
  const reads = () => d.w.calls('forge-calls').filter(c => c.includes('graphql')).length
  const before = reads()
  const branch = 'jd/limit-exports'
  const { dir, base, head } = committed(branch)
  d.w.forgeSays('gh/repos_jd_gizmo_pulls.json', [])
  d.w.forgeSays('gh-POST/repos_jd_gizmo_pulls.json', { html_url: pullUrl(78) })
  const pr = { key: `github.com/${PROJECT}@${branch}`, url: '', host: 'github.com', project: PROJECT, number: '', forge: 'github', repo: 'gizmo', ref: branch }
  const plan = { worktree: dir, remote: 'origin', branch, local: branch, base: 'main', from: base, lease: '', head, commits: [{ sha: head, subject: 'Limit the exports', added: 1, removed: 0 }], checks: [], removes: [] }
  d.save({ id: '2001-open-gizmo', kind: 'open', status: 'pending', at: 1, title: 'Open PR', pr_title: 'Limit the exports', body: 'Limits them.', key: 'open', session: 's-work', claude_session: 's-work', pr, ...plan, command: `git push --receive-pack=git-receive-pack --no-follow-tags --no-recurse-submodules --force-with-lease=${branch}: --end-of-options origin ${head}:refs/heads/${branch}` }, 'dominus', 'approvals', '2001-open-gizmo.json')
  const said = (await d.ask('POST', '/v1/proposals/2001-open-gizmo/approve?wait=true')).json as { isOk: boolean; message: string }
  assert.equal(said.isOk, true, said.message)
  await until(() => reads() > before, 'the PRs read again')
  await until(() => d.w.calls('claude-calls').some(c => c.args.at(-1)?.includes(`pr-babysit ${pullUrl(78)}`)), 'its monitor started')
})
